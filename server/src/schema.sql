CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clerk_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  username TEXT,
  discriminator TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS discriminator TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_discrim
  ON users (username, discriminator)
  WHERE username IS NOT NULL AND discriminator IS NOT NULL;

-- A webhook's pseudo-identity: `messages.author_id` is NOT NULL, and every
-- read path already assumes an author row to join, so a webhook message gets
-- a real row here rather than teaching every one of those paths to handle a
-- null author. `is_webhook` is what excludes it from search, lookup, and
-- mention resolution without a second predicate copied into each of those
-- queries — see the WHERE clause on `searchUsersByPrefix`/`findUserByTag`.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_webhook BOOLEAN NOT NULL DEFAULT FALSE;

-- A CHARACTER account: an operator-provisioned member of the house cast.
--
-- Deliberately NOT `is_webhook`. A webhook's pseudo-row is a posting mechanism —
-- the client badges every one of its messages "not a member", it cannot react,
-- cannot show typing, and never appears in the member list. A character is the
-- opposite: an ordinary account in every read path, which is the entire point.
-- Reusing the webhook flag would have inherited all three of those behaviours
-- and made the cast read as an RSS feed.
--
-- What the flag is FOR is the small set of places where an operator-owned
-- account must behave differently from a person, and each of them names this
-- column rather than guessing from the `clerk_id` prefix:
--
--   * discovery — `searchUsersByPrefix` / `findUserByTag` hide a character from
--     anyone who does not already share a server with it, so the cast is
--     findable inside its community and not enumerable from outside it;
--   * contact — friend requests are refused (services/friends.ts) and DMs are
--     refused in both directions (services/dms.ts), on top of the
--     `dm_privacy = 'nobody'` these rows are created with;
--   * voice — refused at the `join-voice-room` chokepoint (ws/voice.ts);
--   * self-service account lifecycle — deletion and export are refused, because
--     a long-lived bearer token must not be able to erase or exfiltrate the
--     account it authenticates as.
--
-- See services/characters.ts and `character_accounts` at the foot of this file.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_character BOOLEAN NOT NULL DEFAULT FALSE;

-- A labeled bot: a human-shaped account that is not a person for outgoing
-- webhooks. Distinct from is_character (house cast) and is_webhook (incoming
-- execute). Caio#2160 is this — a normal user row whose replies must not
-- wake the same Grok routine that just answered. Set with
-- `UPDATE users SET is_bot = TRUE`; outgoing hooks also take a per-hook
-- skip_user_ids denylist for helpers that are not flagged yet.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_bot BOOLEAN NOT NULL DEFAULT FALSE;

-- The two pseudo-identity flags are mutually exclusive. They are opposite
-- answers to the same question — "is there a person behind this row" — and a
-- row claiming both would be read one way by the client's webhook badge and
-- another by every check listed above.
DO $$
BEGIN
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_pseudo_identity_exclusive;
  ALTER TABLE users
    ADD CONSTRAINT users_pseudo_identity_exclusive
    CHECK (NOT (is_character AND is_webhook));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- The object-storage key of an *uploaded* profile picture, or NULL.
--
-- `avatar_url` above stays what it always was: whatever string is rendered as
-- this person's picture. That may be a Clerk image copied in at signup, a
-- preset the user picked, or a URL they typed — and for an uploaded avatar it
-- is this server's own `/api/avatars/:userId?v=…` route. Keeping the two apart
-- is what lets every existing read (a dozen joins that select `u.avatar_url`
-- and hand it straight to a client) go on working untouched while uploads gain
-- the one thing a URL cannot express: *which object in the bucket this is*.
--
-- That is needed for exactly one reason — deleting it. An avatar that is
-- replaced or cleared leaves bytes behind, and unlike `message_attachments`
-- there is no row here for a sweeper to find later: the account keeps one
-- avatar, so the moment the column is overwritten is the only moment the old
-- key is still known. `updateProfile` is where that happens.
--
-- NULL for every account that predates this, for every Clerk-supplied picture,
-- and for every typed URL — all of which are bytes somebody else holds and we
-- must never try to delete.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_key TEXT;

-- Who is allowed to open a conversation with this user. 'server_members' —
-- "someone I already share a server with" — is the default because a shared
-- server is the only relationship this product models, and expressing the rule
-- in those terms is what avoids building a friend graph to gate it.
--
-- It governs opening a conversation, not an existing one: tightening this must
-- not silently cut off people already talking to you.
ALTER TABLE users ADD COLUMN IF NOT EXISTS dm_privacy TEXT NOT NULL
  DEFAULT 'server_members'
  CHECK (dm_privacy IN ('everyone', 'server_members', 'nobody'));

-- The 18+ age gate. The Terms state a hard 18 minimum and that accounts found
-- to be under it are terminated; these three columns are what makes that claim
-- true of the product rather than only of the page.
--
-- WHAT IS STORED, AND WHY IT IS NOT EVERYONE'S DATE OF BIRTH (LGPD art. 6, III
-- — necessidade). The purpose here is one yes/no: did this account declare an
-- age of at least eighteen. Once that is answered, an adult's exact date of
-- birth adds nothing to the purpose and a great deal to the risk — a full DOB
-- is a strong identifier and a routine knowledge-based-authentication factor
-- somewhere else. So a *passing* declaration is reduced on the spot to a
-- boolean plus the moment of the check, and the date itself is never written.
-- The boolean and the timestamp are what demonstrate diligence: they say the
-- check ran, when, and what it concluded, which is the whole of what an
-- operator or a regulator needs to see for an account that is allowed in.
--
-- A *failing* declaration keeps the date, because there it is the evidence for
-- an irreversible sanction. The appeals path in the Terms is somebody writing
-- "I typed the wrong year"; with only a boolean there is nothing to review, and
-- reviewing it is the difference between an appeal and a form letter. It is the
-- narrower retention of the two — the small set of blocked accounts, not the
-- whole user table.
--
-- All three live on `users` so that deleting the row (LGPD art. 18, VI) takes
-- them with it. There is deliberately no second table to remember.
--
-- EXISTING ACCOUNTS. Every row that predates this migration reads NULL, which
-- is `pending`, which means prompted on next request. They are NOT
-- grandfathered: an account created before the gate is exactly an account whose
-- age was never asked, and the Terms make no exception for when you signed up.
-- The cost is one dialog for everybody; the alternative is a permanent cohort
-- the gate does not cover.
ALTER TABLE users ADD COLUMN IF NOT EXISTS age_checked_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS age_check_passed BOOLEAN;
-- Retained only when `age_check_passed` is FALSE — see above.
ALTER TABLE users ADD COLUMN IF NOT EXISTS age_check_dob DATE;

-- The two answer columns are written together or not at all, and the whole "one
-- attempt only" rule is expressed as `WHERE age_checked_at IS NULL`. If those
-- two ever disagreed, a blocked account would read as never-asked and get a
-- second try — which is the one failure that empties this feature of meaning.
-- ADD CONSTRAINT is not idempotent, so this uses the same DROP-then-ADD block
-- the other constraints in this file use.
DO $$
BEGIN
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_age_check_complete;
  ALTER TABLE users
    ADD CONSTRAINT users_age_check_complete
    CHECK ((age_checked_at IS NULL) = (age_check_passed IS NULL));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- pqp-email-scrub: take the email addresses back out of the rows that already
-- have them.
--
-- `auth/clerk.ts` used to end its display-name chain at
-- `?? primaryEmailAddress?.emailAddress`, so every Clerk account with no name
-- set — which is every account created by "continue with email" — was written
-- in here as its own address. That address was then rendered as the author of
-- every message, shown in the voice roster, and slugified into the handle other
-- people type to mention them (`rafaelcg@gmail.com` -> `rafaelcg_gmail_com`).
-- The code path is fixed; these are the rows it already wrote, and they stay
-- public until something rewrites them.
--
-- WHAT COUNTS AS AN EMAIL HERE. The whole trimmed value, anchored at both ends,
-- no whitespace anywhere, a non-empty local part, and a dot plus two or more
-- letters at the end. That is deliberately narrow, because a false positive
-- destroys a real person's chosen name: "Dave @ Acme", "@rafa", "M@rio" and
-- "meet me @ 5.30" all contain an `@` and none of them match. The same rule is
-- written in TypeScript as `looksLikeEmailAddress` in services/users.ts —
-- change one and change the other.
--
-- WHAT THE ROW BECOMES. Exactly what `placeholderDisplayName` would have
-- produced for that account: `User` plus the first four hex of sha256 over the
-- Clerk id. Same input, same output, so a scrubbed row is indistinguishable
-- from one created after the fix, and nothing about the account leaks — the
-- suffix is a hash, and it exists only so that nameless accounts stay
-- distinguishable from each other on screen.
--
-- THE USERNAME IS ONLY REWRITTEN WHEN IT IS DEMONSTRABLY DERIVED, i.e. when it
-- is character-for-character what `slugifyUsername` would have made of that
-- address, or that slug with the `_xyz` suffix `deriveHandle` adds when a base
-- is full. A handle the person picked themselves is left alone even on a
-- contaminated row: it is the name other people already know them by, and this
-- migration has no business guessing at it. The known gap is a non-ASCII local
-- part — the TypeScript slug folds accents (NFD) and this SQL does not, so
-- `joão@…` would fail the equality test and keep its handle. The display name,
-- which is the disclosure that was actually on screen, is scrubbed regardless.
--
-- IDEMPOTENCE. The predicate is self-limiting — after one pass no row matches —
-- but that is not the reason this is safe to leave in a file that runs on every
-- boot. The reason is the fingerprint: without it, a user who later sets their
-- display name to their own address *on purpose* would have it silently
-- rewritten by the next deploy. The marker in the column comment says the
-- cleanup has run, and changing any part of the rule above changes the marker
-- and re-runs it — the same guard shape as the search-vector migration below.
DO $$
DECLARE
  -- The rule as one string. The fingerprint is taken over this, so a change to
  -- the match, the replacement name, or the handle test all re-arm the pass.
  email_re CONSTANT TEXT := '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$';
  name_rule CONSTANT TEXT := 'User <sha256(clerk_id)[1..4]>';
  handle_rule CONSTANT TEXT := 'username = slug(display_name) | left(slug,28)_[a-z0-9]{3}';
  marker CONSTANT TEXT := 'pqp-email-scrub '
    || md5(email_re || '|' || name_rule || '|' || handle_rule);
  col_attnum SMALLINT;
  row_ users%ROWTYPE;
  digest TEXT;
  base TEXT;
  candidate TEXT;
  probe INT;
  scrubbed INT := 0;
BEGIN
  SELECT a.attnum INTO col_attnum FROM pg_attribute a
  WHERE a.attrelid = 'users'::regclass AND a.attname = 'display_name'
    AND NOT a.attisdropped;

  IF col_description('users'::regclass, col_attnum) IS NOT DISTINCT FROM marker THEN
    RETURN; -- already scrubbed under this exact rule
  END IF;

  -- FOR UPDATE so two servers booting at once cannot both rewrite the same row:
  -- the loser blocks, then re-evaluates the predicate under READ COMMITTED and
  -- finds the row no longer matches.
  FOR row_ IN
    SELECT * FROM users
    WHERE is_webhook = FALSE
      -- A webhook's name was typed by whoever created it, not derived from an
      -- identity provider, so it is not this migration's to rewrite.
      AND display_name ~* email_re
    FOR UPDATE
  LOOP
    digest := encode(sha256(convert_to(row_.clerk_id, 'UTF8')), 'hex');

    -- `slugifyUsername`, restated: lowercase, every run of anything outside
    -- [a-z0-9_] to one underscore, cut to 32, then trim the edges.
    base := regexp_replace(
              left(regexp_replace(lower(row_.display_name), '[^a-z0-9_]+', '_', 'g'), 32),
              '^_+|_+$', '', 'g');

    candidate := NULL;
    IF row_.username IS NOT NULL AND base <> '' AND (
         row_.username = base
         OR row_.username ~ ('^' || left(base, 28) || '_[a-z0-9]{3}$')
       ) THEN
      -- `user_<digest>`, the handle this account would have been given had it
      -- signed up after the fix. Widen the digest on the (negligible) chance
      -- that another scrubbed row already holds this exact name and number.
      FOR probe IN 4..16 LOOP
        candidate := 'user_' || left(digest, probe);
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM users u
          WHERE u.username = candidate
            AND u.discriminator IS NOT DISTINCT FROM row_.discriminator
            AND u.id <> row_.id);
        candidate := NULL;
      END LOOP;
      -- Unreachable short of 13 colliding digests; the id cannot collide.
      IF candidate IS NULL THEN
        candidate := left('user_' || replace(row_.id::text, '-', ''), 32);
      END IF;
    END IF;

    UPDATE users
    SET display_name = 'User ' || left(digest, 4),
        username = COALESCE(candidate, username)
    WHERE id = row_.id;
    scrubbed := scrubbed + 1;
  END LOOP;

  IF scrubbed > 0 THEN
    RAISE NOTICE 'pqp: removed an email address from % user row(s)', scrubbed;
  END IF;

  EXECUTE format('COMMENT ON COLUMN users.display_name IS %L', marker);
END $$;

-- Blocking is one-directional (blocker → blocked) and self-serve. It exists
-- because a DM is a contact channel nobody else moderates: every other sanction
-- in the product is something a moderator does on a server's behalf, and none
-- of them help a user who just wants one person out of their own feed.
CREATE TABLE IF NOT EXISTS user_blocks (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, blocked_user_id),
  CHECK (user_id <> blocked_user_id)
);

-- Enforcement asks "does either of these two block the other", so half of every
-- check reads the pair backwards — a direction the primary key cannot serve,
-- and it sits on the message-send path.
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked
  ON user_blocks (blocked_user_id, user_id);

-- How many new blocks an account made per UTC day, for the operator-ticket cap
-- in services/block-notice.ts. A COUNTER, not a count of `user_blocks` rows:
-- unblocking deletes the row, so counting rows lets a block/unblock cycle reset
-- the cap. Holds numbers only, no counterpart, and a few days of history.
CREATE TABLE IF NOT EXISTS user_block_days (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- One JSONB blob per user rather than a column per setting: the set of
-- preferences churns, and a column each would mean a migration each. The shape
-- is validated by `userPreferencesSchema` before anything is written.
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One-shot data migrations, by name.
--
-- Everything else in this file is a *structural* statement that is safe to
-- replay: CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, DROP-then-ADD
-- for constraints. A backfill is not like that. It writes rows whose meaning
-- depends on *when* it ran, so replaying it on every boot would keep applying
-- yesterday's answer to accounts created since. This table is what makes
-- "already done" a fact the next boot can read.
CREATE TABLE IF NOT EXISTS data_migrations (
  name       TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Grandfather every account that existed before first-run onboarding shipped.
--
-- Onboarding runs for a user whose preferences carry no `onboardedAt`. Without
-- this block that is every account ever created, so the day it deploys, every
-- existing user signs in and is handed a wizard about a handle they have been
-- using for months — which is exactly the surprise the flow exists to prevent.
--
-- Marking them instead of dating them: `users.created_at` is right here and it
-- is tempting to write `WHERE created_at < <deploy time>`, but that constant has
-- to be guessed at authoring time and is wrong on every self-hosted instance
-- that deploys later. "Whoever already existed the first time this ran" needs no
-- constant and is correct on every instance.
--
-- Runs exactly once per database. On a fresh one it marks nothing and records
-- itself, which is also correct: there is nobody to grandfather, and everyone
-- who signs up afterwards should see the flow.
--
-- ONE EXCEPTION, AND IT IS THE POINT. An account whose display name is still
-- `placeholderDisplayName` — `User` plus four hex — has provably never been
-- asked what it wants to be called. Either nothing was derivable from its
-- identity provider, or the `pqp-email-scrub` pass above just took an address
-- out of that column. Age is the wrong test for those: they are old accounts in
-- exactly the state onboarding exists to fix, and grandfathering them would
-- leave a permanent cohort called "User 3f9a" with no prompt to fix it. They are
-- left unmarked, so they get the flow once — and finishing or skipping it writes
-- the key, so it is once and not every session. This block runs AFTER the scrub
-- for that reason: before it, those rows still read as email addresses and would
-- be grandfathered by mistake. Keep the order.
--
-- The pattern is `placeholderDisplayName`'s output restated. Someone who
-- deliberately names themselves "User 1a2b" gets one dismissible dialog.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'onboarding_grandfather_2026_08'
  ) THEN
    INSERT INTO user_preferences (user_id, settings)
    SELECT
      id,
      jsonb_build_object(
        'onboardedAt',
        to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      )
    FROM users
    WHERE display_name !~ '^User [0-9a-f]{4}$'
    ON CONFLICT (user_id) DO UPDATE
      -- `||` is a shallow merge with the right side winning, the same rule
      -- `mergePreferences` relies on: an account that already stored a theme
      -- keeps it and gains this key.
      SET settings = user_preferences.settings || EXCLUDED.settings;

    INSERT INTO data_migrations (name) VALUES ('onboarding_grandfather_2026_08');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS servers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Idempotency for room creation: an optional client-supplied key on
-- POST /api/servers and POST /api/import/discord/apply, scoped per caller.
-- The first request with a key inserts this row with server_id still NULL
-- and fills it in before committing; a concurrent request with the same key
-- blocks on the unique index until that commit (ordinary Postgres MVCC, no
-- advisory lock needed), then reads back the room the first request made
-- instead of making a second one. Pruned after 24h by
-- `pruneExpiredServerIdempotencyKeys` (server/src/jobs.ts); a client that
-- never sends the header never touches this table. See
-- server/src/services/idempotency-keys.ts.
CREATE TABLE IF NOT EXISTS server_create_idempotency_keys (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  server_id UUID REFERENCES servers(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS server_create_idempotency_keys_created_at_idx
  ON server_create_idempotency_keys (created_at);

CREATE TABLE IF NOT EXISTS server_members (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, user_id)
);

-- Expand role check if table already existed with old constraint
DO $$
BEGIN
  ALTER TABLE server_members DROP CONSTRAINT IF EXISTS server_members_role_check;
  ALTER TABLE server_members
    ADD CONSTRAINT server_members_role_check
    CHECK (role IN ('owner', 'admin', 'member'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text', 'voice')),
  position INTEGER NOT NULL DEFAULT 0,
  is_private BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS topic TEXT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS image_url TEXT;

-- A conversation — a DM or a group DM — is a channel with no server. Modelling
-- it as a channel row rather than as its own table is what lets messages, read
-- cursors, reactions, mentions and attachments carry over untouched; a parallel
-- messaging path is how this feature turns into a rewrite.
ALTER TABLE channels ALTER COLUMN server_id DROP NOT NULL;

ALTER TABLE channels ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'server'
  CHECK (kind IN ('server', 'dm', 'group'));

-- `kind` and `server_id` have to agree in both directions or the access
-- predicates answer the wrong question. A row claiming kind='server' with no
-- server joins to no `server_members` row and vanishes from every read path,
-- while a conversation that kept a server_id would be visible to that server's
-- owners and admins through the role branch of `channelVisibleSql` — a private
-- conversation leaking to people who were never in it. Pairing them is what
-- makes "is this a conversation" a fact about the row itself.
--
-- ADD CONSTRAINT is not idempotent, so it uses the same DROP-then-ADD block as
-- the server_members role check above. An exception rolls the whole block back,
-- so a database whose rows currently violate this keeps the constraint it
-- already had, and heals on the next boot after the rows are fixed.
DO $$
BEGIN
  ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_server_kind_check;
  ALTER TABLE channels
    ADD CONSTRAINT channels_server_kind_check
    CHECK ((kind = 'server') = (server_id IS NOT NULL));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Participants of a conversation are rows here, same as the allowlist of a
-- private server channel — so `channel_members` is the one membership table and
-- idx_channel_members_user_channel below already indexes the user→channels
-- direction the conversation list needs.
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, user_id)
);

-- The 1:1 conversation index, keyed by the *sorted* uuid pair.
--
-- Sorting is the entire reason this table exists rather than a unique index
-- over an unordered pair: (a,b) and (b,a) are two different rows to Postgres,
-- so two people tapping "message" on each other in the same instant would each
-- insert their own and end up in two different conversations, each seeing half
-- the thread. Sorted, both inserts collide on one primary key and the loser
-- reads the winner's channel — which is what makes POST /api/dms idempotent
-- under concurrency without taking a lock. The CHECK is what keeps that true:
-- an unsorted row written by mistake re-opens the race for that pair forever.
--
-- Group DMs are deliberately absent. They have no canonical identity — the same
-- three people may want two separate rooms — so a group is always created new.
CREATE TABLE IF NOT EXISTS dm_pairs (
  low_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  high_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  PRIMARY KEY (low_user_id, high_user_id),
  CHECK (low_user_id < high_user_id)
);

-- Unique rather than plain: one channel is at most one pair. It also gives the
-- ON DELETE CASCADE an index to use, without which every channel delete
-- seq-scans this table.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dm_pairs_channel
  ON dm_pairs (channel_id);

CREATE TABLE IF NOT EXISTS server_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The voice channel an invite was made in: the join lands there. NULL is every
-- ordinary invite. No foreign key on purpose: it is a hint that is checked again
-- on every join, so an id whose channel is gone simply lands nobody.
ALTER TABLE server_invites ADD COLUMN IF NOT EXISTS channel_id UUID;

-- Bans outlive membership, so a kicked user cannot walk back in with an invite.
CREATE TABLE IF NOT EXISTS server_bans (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  banned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, user_id)
);

-- CREATE TABLE IF NOT EXISTS never adds a column to a table that already exists,
-- so databases created before `reason` need it backfilled explicitly.
ALTER TABLE server_bans ADD COLUMN IF NOT EXISTS reason TEXT;

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ
);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

-- Replies point at the message they answer. ON DELETE SET NULL, never CASCADE:
-- deleting one message must not silently take every answer to it with it.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id UUID
  REFERENCES messages(id) ON DELETE SET NULL;

-- Partial: the overwhelming majority of messages are not replies, and this index
-- only exists to make the parent lookup and the SET NULL sweep cheap.
CREATE INDEX IF NOT EXISTS idx_messages_reply_to
  ON messages (reply_to_id) WHERE reply_to_id IS NOT NULL;

-- ------------------------------------------------------------------ chance + polls
--
-- A slash randomizer stores its structured result on the message. The plaintext
-- `body` is still written so search, notifications, and older clients have
-- something to show. A poll is a sibling of the message (one-to-one) rather
-- than a JSON blob: votes need a real unique constraint per option and user.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS chance JSONB;

-- ------------------------------------------------------------------ system messages
-- A message the server wrote for a product action rather than somebody typing
-- it. Today only 'nudge' (chamar a atenção, packages/shared/src/nudge.ts),
-- stored with the plaintext body every older client renders. Nullable, no
-- index, no backfill: an ordinary message is NULL. The unanswered-nudge check
-- reads the newest rows of one conversation through the existing
-- (channel_id, created_at) index, so it needs nothing of its own.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS system_kind TEXT;

-- Idempotent sends. A client that queued a message offline may deliver the
-- same frame twice (a reconnect flush and a reload both replay it), so the
-- nonce it already put on the wire is stored and made unique per author and
-- channel. The insert is `ON CONFLICT DO NOTHING` and the existing row is
-- re-broadcast to that sender only. NULL for HTTP sends, webhooks and every
-- message older than the column: the partial index keeps those free.
-- The unique index is NOT built here: this file is one transaction and a
-- plain CREATE INDEX on `messages` would hold a write lock for the whole
-- build on a table with history. `ensureConcurrentIndexes` in db.ts builds
-- it CONCURRENTLY right after this file runs, before the server listens.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS nonce TEXT;

CREATE TABLE IF NOT EXISTS polls (
  message_id UUID PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  allow_multiselect BOOLEAN NOT NULL DEFAULT FALSE,
  closes_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS poll_options (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  position INT NOT NULL,
  label TEXT NOT NULL,
  UNIQUE (message_id, position)
);

CREATE TABLE IF NOT EXISTS poll_votes (
  option_id UUID NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (option_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_poll_options_message
  ON poll_options (message_id, position);

CREATE INDEX IF NOT EXISTS idx_poll_votes_user
  ON poll_votes (user_id);

-- One shuffled shoe per channel. /draw takes from the front; /shuffle replaces it.
CREATE TABLE IF NOT EXISTS channel_decks (
  channel_id UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  remaining JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------ search
--
-- Full-text search. Everything the index and the query have to agree on lives
-- in this block: the two text search configurations, the expression the stored
-- column is generated from, and the two functions services/search.ts calls.
-- The application names no configuration at all — if it could, the query could
-- be stemmed differently from the index, which does not fail, it just quietly
-- stops matching.
--
-- Portuguese AND English, both accent-folded, indexed side by side. The
-- audience is Brazilian and the product's own vocabulary is English, and a
-- single configuration cannot serve both: measured over 30 Portuguese and 15
-- English word pairs a reader would expect to match each other,
--
--   config          pt      en
--   'english'        2/30   15/15   <- what this used to be
--   'portuguese'    10/30    2/15   <- merely the inverse mistake
--   'simple'         0/30    0/15
--   pt||en          10/30   15/15   <- stemming both ways, still accent-blind
--   pqp_pt||pqp_en  25/30   15/15   <- this
--
-- Half of the Portuguese failures are nothing to do with stemming: Brazilians
-- type "nao", "voce", "reuniao" and the message says "não", "você", "reunião".
-- unaccent fixes those and costs a little stemmer accuracy on the words that
-- keep their accents (the snowball rules read them), which the numbers say is
-- a trade worth taking.
--
-- Cost, measured on 100k chat-length rows: GIN index 2.5 MB -> 3.9 MB, stored
-- vectors 12 MB -> 18 MB, and ~6 microseconds more per INSERT. Two ORed halves
-- also make stop words harmless in both directions — a query that is all
-- Portuguese stop words survives in the English half and vice versa, so
-- neither list can silently empty a query.
--
-- Consequence to know about: `||` shifts the second half's positions past the
-- first, so ts_rank_cd's proximity is only meaningful within a half, and a word
-- both stemmers agree on is counted twice. Rank order is approximate anyway.

-- unaccent is a *trusted* extension from PG13 on, so the database owner can
-- install it without superuser. If a host refuses anyway, warn and carry on
-- with plain snowball: initDb() throwing is process.exit(1), and search being
-- accent-sensitive is not worth a boot loop.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS unaccent;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'pqp: unaccent unavailable (%) — search will be accent-sensitive',
    SQLERRM;
END $$;

-- pqp_pt / pqp_en. Two configurations rather than one with both stemmers
-- chained: a snowball dictionary accepts every token it is handed, so anything
-- after it in a mapping is unreachable.
--
-- ALTER MAPPING replaces, so re-running this is a catalog write and nothing
-- more. It does NOT recompute stored vectors — that is what the fingerprint
-- below is for.
DO $$
DECLARE
  dicts TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'pqp_pt') THEN
    CREATE TEXT SEARCH CONFIGURATION pqp_pt (COPY = portuguese);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'pqp_en') THEN
    CREATE TEXT SEARCH CONFIGURATION pqp_en (COPY = english);
  END IF;

  -- Visible, not merely present: an unaccent installed into a schema outside
  -- search_path is one the ALTER below could not resolve by bare name.
  dicts := CASE
    WHEN EXISTS (
      SELECT 1 FROM pg_ts_dict d
      WHERE d.dictname = 'unaccent' AND pg_ts_dict_is_visible(d.oid))
    THEN 'unaccent, ' ELSE '' END;

  EXECUTE format(
    'ALTER TEXT SEARCH CONFIGURATION pqp_pt
       ALTER MAPPING FOR hword, hword_part, word WITH %sportuguese_stem', dicts);
  EXECUTE format(
    'ALTER TEXT SEARCH CONFIGURATION pqp_en
       ALTER MAPPING FOR hword, hword_part, word WITH %senglish_stem', dicts);
END $$;

-- Two plural classes snowball's Portuguese stemmer does not handle, patched
-- ahead of it. These are not obscure: "mensagem"/"mensagens" is the first
-- example anyone reaches for, and this product's own nouns are the -ção family
-- — "configurações", "notificações", "opções", "sessões". Postgres stems every
-- one of those to something the singular does not share:
--
--   mensagem -> mensag   but  mensagens    -> mensagens
--   opção    -> opçã     but  opções       -> opçõ
--
-- Two word-final rewrites fix both classes, run before unaccent so they see the
-- accented spelling and before the stemmer so it gets a singular:
--
--   -ns  -> -m    mensagens, imagens, homens, ordens, fins, sons
--   -ões -> -ão   opções, configurações, reuniões, irmãos  (and the unaccented
--                 -oes/-aos/-aes people actually type)
--
-- Two chars of stem are required first, which is what keeps "uns", "aos" and
-- "nos" out of it. Being deterministic and applied to the query as well as the
-- body, a wrong rewrite cannot lose a match — "runs" becomes "rum" on both
-- sides and still finds itself (and the English half stems it properly
-- regardless). The only cost of a bad rule is two unrelated words colliding.
--
-- Not attempted: -l/-is ("canal"/"canais"). Its rules need the accent to
-- disambiguate — "papéis" is "papel" but "fáceis" is "fácil" — which the
-- unaccented spellings people type do not carry. Doing it properly needs a
-- hunspell pt_BR dictionary, and that means dictionary files on the database
-- host, which managed Postgres does not give us.
CREATE OR REPLACE FUNCTION pqp_pt_plurals(t TEXT) RETURNS TEXT
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT regexp_replace(
           regexp_replace(t, '(\m\w{2,})(ões|ãos|ães|oes|aos|aes)\M', '\1ao', 'gi'),
           '(\m\w{2,})ns\M', '\1m', 'gi')
$$;

-- The query side of the pair. services/search.ts calls these and never names a
-- configuration itself, so index and query cannot disagree.
CREATE OR REPLACE FUNCTION pqp_search_query(q TEXT) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT websearch_to_tsquery('pqp_pt', pqp_pt_plurals(q))
      || websearch_to_tsquery('pqp_en', q)
$$;

-- ts_headline re-parses the body under one configuration, so a hit found by the
-- other half would come back with nothing marked up. Try Portuguese, and only
-- when it highlighted nothing pay for the English pass. `marker` is the
-- caller's StartSel so the highlight delimiters stay defined in one place
-- (@pqp/shared) rather than being restated in SQL.
CREATE OR REPLACE FUNCTION pqp_search_headline(
  body TEXT, q tsquery, opts TEXT, marker TEXT
) RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN pt.h LIKE '%' || marker || '%' THEN pt.h
              ELSE ts_headline('pqp_en', body, q, opts) END
  FROM (SELECT ts_headline('pqp_pt', body, q, opts) AS h) pt
$$;
-- When neither half highlights anything both calls return the same thing —
-- the opening fragment of the body — so the fallback needs no third branch.

-- The stored vector. GENERATED ... STORED rather than a trigger: it cannot
-- drift from the body it describes, edits maintain it for free, and existing
-- rows are backfilled by the ALTER.
--
-- Changing the expression means dropping and re-adding the column, which
-- rewrites the table under ACCESS EXCLUSIVE and rebuilds the GIN index. This
-- file runs on EVERY boot, so doing that unconditionally would be a rewrite per
-- restart. The guard is a fingerprint stashed in the column's COMMENT: the
-- expression text plus the lexemes the whole pipeline actually produces for a
-- canary string. Comparing the expression alone would not be enough — ALTERing
-- a configuration, replacing pqp_pt_plurals, or unaccent appearing on a host
-- that lacked it all change the lexemes without changing one character of the
-- expression, and Postgres does not recompute stored generated columns when
-- that happens. Running the canary through the real expression catches every
-- one of those; the comment lives and dies with the column, so a dropped
-- column cannot leave a marker claiming it is current.
--
-- This is the cheapest moment this migration will ever have: production holds
-- 26 messages. A version of this against a large table would need a new column
-- written in batches, CREATE INDEX CONCURRENTLY, and a swap — none of which is
-- possible inside schema.sql, because the whole file is one implicit
-- transaction and CONCURRENTLY cannot run in one.
DO $$
DECLARE
  -- One template, filled with `body` to build the column and with the canary to
  -- fingerprint it — so the fingerprint is the output of this exact expression
  -- rather than a second description of it that could fall behind.
  expr CONSTANT TEXT :=
    'to_tsvector(''pqp_pt'', pqp_pt_plurals(%1$s)) || to_tsvector(''pqp_en'', %1$s)';
  -- Accents, both plural classes, stemming, and both stop word lists in one
  -- string. Anything the fingerprint should notice has to be exercised here.
  canary CONSTANT TEXT :=
    'não configurações mensagens jogando deploying the de para com';
  column_expr TEXT;
  lexemes TEXT;
  marker TEXT;
  col_attnum SMALLINT;
BEGIN
  column_expr := format(expr, 'body');
  EXECUTE format('SELECT (%s)::text', format(expr, quote_literal(canary)))
    INTO lexemes;
  marker := 'pqp-search ' || md5(column_expr || '|' || lexemes);

  SELECT a.attnum INTO col_attnum FROM pg_attribute a
  WHERE a.attrelid = 'messages'::regclass AND a.attname = 'search_tsv'
    AND NOT a.attisdropped;

  IF col_attnum IS NULL THEN
    EXECUTE format(
      'ALTER TABLE messages ADD COLUMN search_tsv tsvector
         GENERATED ALWAYS AS (%s) STORED', column_expr);
  ELSIF col_description('messages'::regclass, col_attnum) IS DISTINCT FROM marker THEN
    -- Dropping the column takes idx_messages_search with it; the CREATE INDEX
    -- below puts it back.
    ALTER TABLE messages DROP COLUMN search_tsv;
    EXECUTE format(
      'ALTER TABLE messages ADD COLUMN search_tsv tsvector
         GENERATED ALWAYS AS (%s) STORED', column_expr);
  ELSE
    RETURN; -- already current: no rewrite, no comment write
  END IF;

  EXECUTE format('COMMENT ON COLUMN messages.search_tsv IS %L', marker);
END $$;

CREATE INDEX IF NOT EXISTS idx_messages_search
  ON messages USING GIN (search_tsv);

-- (channel_id, created_at, id) keeps keyset pagination ordering stable when two
-- messages land in the same millisecond.
CREATE INDEX IF NOT EXISTS idx_messages_channel_created
  ON messages (channel_id, created_at DESC, id DESC);

-- Who was @-mentioned, resolved at write time so unread badges are a join
-- rather than a scan of every message body.
CREATE TABLE IF NOT EXISTS message_mentions (
  message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_message_mentions_user
  ON message_mentions (user_id);

-- Per-user read cursor. Absent row means "never opened", which reads as
-- everything unread.
CREATE TABLE IF NOT EXISTS channel_reads (
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS message_reactions (
  message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (message_id, user_id, emoji)
);

-- Uploaded files. The bytes live in S3-compatible object storage (R2 hosted,
-- MinIO for self-hosters); this table is the index that names them.
--
-- storage_key is generated by the server when the upload URL is minted, never
-- taken from the client: a client-chosen key lets one user sign a PUT over
-- another user's object.
--
-- A row is born with message_id NULL and is claimed by the message insert in
-- the same transaction, so "unclaimed" is an ordinary in-flight state rather
-- than corruption.
--
-- ON DELETE SET NULL, not CASCADE. CASCADE is the obvious-looking choice and it
-- is the one that leaks forever: deleting a message would delete the only row
-- that records its storage keys, leaving the objects in the bucket with nothing
-- left to name them. SET NULL instead files a deleted message's attachments
-- back under exactly the predicate that already covers uploads nobody ever
-- posted, so one sweeper — message_id IS NULL AND created_at older than an hour
-- — deletes both the row and the object for both cases.
CREATE TABLE IF NOT EXISTS message_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  uploader_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Uploads that were copied at send (`attachment_pin_copy`) and are to be
-- deleted once their upload URL can no longer be used. Its own table because
-- the attachment, its channel or its uploader may be gone by then.
CREATE TABLE IF NOT EXISTS attachment_upload_cleanup (
  object_key    TEXT PRIMARY KEY,
  delete_after  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachment_upload_cleanup_due
  ON attachment_upload_cleanup (delete_after);

-- The sender's order, recorded at claim time. created_at is mint order, which
-- is not the same thing: mints are issued concurrently and an image waits on a
-- decode before it mints, so dropping photo.png then clip.mp4 routinely mints
-- the video first and the message would silently reorder itself on the next
-- reload. Rows claimed before this column existed all read 0 and keep falling
-- back to created_at.
ALTER TABLE message_attachments
  ADD COLUMN IF NOT EXISTS position SMALLINT NOT NULL DEFAULT 0;

-- An attachment whose bytes live on somebody else's host. GIFs are the case:
-- the picker returns a GIF provider URL, and re-hosting a GIF we are allowed
-- to hot-link would cost storage and egress to gain nothing.
--
-- Making a GIF an attachment rather than the message body is what lets it carry
-- a caption, be edited without exposing the URL, and be previewed before
-- sending. While a GIF *was* the body, adding a word to it stopped it rendering
-- as media, because the render test is "the body is nothing but a GIF URL".
--
-- Exactly one source per row: `storage_key` for bytes we hold, `remote_url` for
-- bytes we do not. The CHECK is what stops a row from being silently both or
-- neither, which the delete and sweep paths would each read the wrong way.
ALTER TABLE message_attachments ALTER COLUMN storage_key DROP NOT NULL;
ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS remote_url TEXT;

DO $$
BEGIN
  ALTER TABLE message_attachments DROP CONSTRAINT IF EXISTS message_attachments_source_check;
  ALTER TABLE message_attachments
    ADD CONSTRAINT message_attachments_source_check
    CHECK ((storage_key IS NULL) <> (remote_url IS NULL));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Partial on both sides, because the two access patterns never overlap: reads
-- fetch attachments for a page of messages, the sweeper only ever looks at rows
-- with no message. A single full index would carry each set through the other's
-- lookups for nothing.
CREATE INDEX IF NOT EXISTS idx_message_attachments_message
  ON message_attachments (message_id) WHERE message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_message_attachments_unclaimed
  ON message_attachments (created_at) WHERE message_id IS NULL;

-- ---------------------------------------------------------------- image safety
--
-- The verdict a content scanner reached about this object, kept on the row
-- rather than in a side table because it is a property OF the attachment and
-- every path that reads an attachment already has this row in hand.
--
-- It exists to be evidence. A takedown, a police request or an appeal all ask
-- the same question months later — "what did you know, when, and who told you"
-- — and a boolean `is_safe` cannot answer any of it. Provider, score, labels
-- and timestamp are recorded together so the answer is reconstructable from the
-- row alone, without the provider's own logs (which a free tier does not keep).
--
-- `unscanned` is the default and is deliberately NOT a synonym for `pass`. It
-- is the honest state of every row written before scanning existed, and of
-- every row on a deployment with no scanner configured. Anything that treats
-- the two as equivalent is claiming a check that never ran.
--
--   unscanned  no scanner configured, or the row predates scanning
--   skipped    scanner configured, but this type is not scannable (video, pdf)
--   pass       the scanner looked and found nothing over threshold
--   flagged    over the review threshold: visible, but a report was filed
--   rejected   over the block threshold: never attached, object quarantined
--   error      the scanner could not answer (down, timed out, garbage back)
--
-- `error` is a terminal recorded state and not a retry queue. Under the default
-- fail-closed mode an `error` row is dropped from its message exactly like a
-- failed HEAD, so it is already invisible; the row survives so that "the
-- scanner was broken between 14:00 and 15:00" is a fact on disk rather than an
-- inference from missing images.
ALTER TABLE message_attachments
  ADD COLUMN IF NOT EXISTS scan_status TEXT NOT NULL DEFAULT 'unscanned';

DO $$
BEGIN
  ALTER TABLE message_attachments DROP CONSTRAINT IF EXISTS message_attachments_scan_status_check;
  ALTER TABLE message_attachments
    ADD CONSTRAINT message_attachments_scan_status_check
    CHECK (scan_status IN ('unscanned', 'skipped', 'pass', 'flagged', 'rejected', 'error'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Which scanner said so. Null while `scan_status = 'unscanned'`; a provider name
-- afterwards, so switching provider does not silently reinterpret old verdicts
-- against a new one's scale.
ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS scan_provider TEXT;

-- The highest category score the provider returned, 0..1. Normalised by the
-- adapter, because "0.94" means nothing without knowing whose 0.94 it is — which
-- is what `scan_provider` above is for.
ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS scan_score REAL;

-- The categories that crossed the threshold, as a JSON array of strings. The
-- score says how sure; this says of what, and it is the part a human reading a
-- report actually needs.
ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS scan_labels JSONB;

ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ;

-- Set when a scan rejected the object. Two things follow from it, and they are
-- the whole reason it is a timestamp and not a flag on `scan_status`:
--
-- 1. THE SWEEPER MUST NOT TOUCH IT. A rejected attachment is never claimed, so
--    its `message_id` stays NULL and the orphan sweep would delete row and
--    object within the hour — destroying the only evidence that the upload ever
--    happened, at the exact moment a moderator is being asked to look at it.
-- 2. IT IS NOT KEPT FOREVER EITHER. Holding illegal material indefinitely is
--    its own problem, and an operator who has not looked at their queue in a
--    month is not going to. The sweeper collects quarantined rows once
--    `CONTENT_SCAN_QUARANTINE_DAYS` (default 30) has passed, which is long
--    enough to answer a request and short enough not to become an archive.
ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS quarantined_at TIMESTAMPTZ;

-- The quarantine sweep's whole working set, and tiny — partial so it costs
-- nothing on a deployment that has never quarantined anything, which is every
-- deployment with no scanner configured.
CREATE INDEX IF NOT EXISTS idx_message_attachments_quarantined
  ON message_attachments (quarantined_at) WHERE quarantined_at IS NOT NULL;

-- ---------------------------------------------------------------- voice notes
--
-- A voice note is an ordinary `message_attachments` row (the bytes, the
-- claim, the sweep, the signed reads) plus this 1:1 side row, which holds what
-- only a note has. A side table rather than columns on the hot table: nothing
-- here ALTERs `message_attachments`, and a later `video` note gets a sibling
-- table of its own instead of a kind column. CASCADE, not SET NULL: this row
-- names no object in the bucket, so it has nothing to leak, and it must go
-- with the attachment the sweeper deletes.
--
-- Written in the same statement as the attachment, at mint, behind the
-- `voice_notes` runtime flag. Every transcript and playback column is
-- reserved for later work so that work needs no migration of this table:
--   duration_ms           the recorder's count, what the card shows
--   waveform              64 peaks, base64
--   codec                 filled once the bytes have been parsed
--   verified_duration_ms  the duration read from the container headers
--   transcribe_allowed    the sender's consent, copied at mint (default on)
--   transcript_*          the speech-to-text result and its provenance
--   playback_key / _content_type  a transcoded copy for clients that cannot
--                         play the original (reserved for iOS and WebM). It
--                         names a bucket object, so whatever first fills it
--                         must also teach the attachment sweeps to delete it.
CREATE TABLE IF NOT EXISTS message_attachment_voice (
  attachment_id UUID PRIMARY KEY REFERENCES message_attachments(id) ON DELETE CASCADE,
  duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 300 AND 300000),
  waveform TEXT NOT NULL CHECK (octet_length(waveform) <= 128),
  codec TEXT,
  verified_duration_ms INTEGER CHECK (verified_duration_ms >= 0),
  transcribe_allowed BOOLEAN NOT NULL DEFAULT TRUE,
  transcript_status TEXT NOT NULL DEFAULT 'none'
    CHECK (transcript_status IN ('none', 'pending', 'done', 'no_speech', 'failed', 'unavailable')),
  transcript_text TEXT CHECK (char_length(transcript_text) <= 4000),
  transcript_language TEXT,
  transcript_provider TEXT,
  transcribed_at TIMESTAMPTZ,
  playback_key TEXT UNIQUE,
  playback_content_type TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Who has played a voice note, and when they first did. One row per listener:
-- the primary key is what makes `POST /api/attachments/:id/listened`
-- idempotent (a replay is `ON CONFLICT DO NOTHING`, and only the insert that
-- wins sends a live frame). Filled for every channel; whether anybody else
-- may SEE it is decided on read (a conversation of at most ten people, the
-- author only), never by what is stored. Keyed to the attachment, not the
-- message: it is the note that was heard, and CASCADE takes the rows with
-- the note the sweeper or a message delete removes. user_id cascades with the
-- account. The PK leads with attachment_id, which is the direction every read
-- takes (one batch of notes), so no second index; deleting a user scans by
-- user_id, and that index below keeps it from walking the table.
CREATE TABLE IF NOT EXISTS voice_note_listens (
  attachment_id UUID NOT NULL REFERENCES message_attachments(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (attachment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_voice_note_listens_user
  ON voice_note_listens (user_id);

-- The operator metrics read "notes minted in the last 24 hours / 7 days" and
-- "first plays in the last 24 hours" (`services/voice-note-metrics.ts`). Both
-- are time windows over tables that only grow, and neither has another index
-- that leads with time, so without these each refresh of the dashboard would
-- read every note ever sent.
CREATE INDEX IF NOT EXISTS idx_message_attachment_voice_created
  ON message_attachment_voice (created_at);
CREATE INDEX IF NOT EXISTS idx_voice_note_listens_listened
  ON voice_note_listens (listened_at);

-- ---------------------------------------------------------------- speech jobs
--
-- The worker's queue for anything that needs the bytes of a recording:
--   voice_note       transcribe a voice note (speech-to-text provider)
--   voice_transcode  make the AAC copy of an Opus note (ffmpeg), into
--                    message_attachment_voice.playback_key
--   party_question   reserved for watch party voice questions; nothing
--                    enqueues or claims it yet
--   community_home_captions  subtitles of a Baú video, keyed by post_id (below)
--   jam_video_transcode      the MP4 copy of a Jam camera video, keyed by
--                            track_id (in the jam block)
--   jam_audio_copy           the Opus listening copy of a Jam stem, keyed by
--                            track_id (in the jam block)
--
-- Enqueued in the same transaction as the message that carries the note
-- (`services/speech-jobs.ts`), or by the lazy request route, so a crash
-- between "sent" and "queued" cannot happen. Claimed with FOR UPDATE SKIP
-- LOCKED and a lease, so any number of workers can poll it, and a worker that
-- dies mid-job leaves a row whose lease expires and is claimed again.
-- `attempts` is bumped AT CLAIM, so a job that crashes its worker every time
-- still runs out of attempts instead of looping forever.
--
-- One row per (kind, attachment) EVER: the unique index is the dedupe for an
-- eager enqueue racing a lazy request. A finished row is kept (it is tiny and
-- CASCADEs with the attachment) and is what a re-request is checked against.
CREATE TABLE IF NOT EXISTS speech_jobs (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('voice_note', 'voice_transcode', 'party_question')),
  attachment_id UUID REFERENCES message_attachments(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  leased_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  -- ISO-639-1, set at enqueue for a short clip (the sender's locale): Whisper
  -- guesses the language badly on a couple of seconds of audio.
  language_hint TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  CHECK (kind = 'party_question' OR attachment_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_speech_jobs_kind_attachment
  ON speech_jobs (kind, attachment_id) WHERE attachment_id IS NOT NULL;
-- The claim's scan: only live rows, in the order they become due.
CREATE INDEX IF NOT EXISTS idx_speech_jobs_due
  ON speech_jobs (run_after, id) WHERE status IN ('queued', 'running');
-- What settled lately, for the operator metrics' success rate and latency
-- ("jobs finished in the last 24 hours"). Partial like the one above, and for
-- the same reason: the rows that are neither done nor failed have no
-- `finished_at` and are the other index's.
CREATE INDEX IF NOT EXISTS idx_speech_jobs_finished
  ON speech_jobs (finished_at) WHERE status IN ('done', 'failed');

-- Seconds of audio sent to the speech provider per UTC day, shared by every
-- worker, reserved atomically before each call so the daily cap
-- (VOICE_STT_DAILY_SECONDS) means the deployment and not one process.
CREATE TABLE IF NOT EXISTS speech_usage_daily (
  day DATE PRIMARY KEY,
  seconds INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0
);

-- Pinned messages surface the ones worth finding again without a search. Kept
-- on the message row rather than a join table: a message can be pinned in
-- only one place (its own channel), so a separate table would let two rows
-- reference the same pin for no reason, and every existing read path already
-- has the message row in hand.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
-- ON DELETE SET NULL, matching reply_to_id and message_attachments: the
-- account that pinned something leaving the server must not silently unpin it
-- or leave a dangling reference.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_by UUID
  REFERENCES users(id) ON DELETE SET NULL;

-- Partial for the same reason idx_messages_reply_to is: the overwhelming
-- majority of rows are never pinned, and this index exists only to make "list
-- this channel's pins" and the cap check on pinning a new one cheap.
CREATE INDEX IF NOT EXISTS idx_messages_pinned
  ON messages (channel_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_channels_server
  ON channels (server_id, position);

-- A category is another channel row (type='category') rather than a separate
-- table: Discord's own model, and it means permission-overwrite inheritance —
-- not built yet — will one day walk one table instead of two. `parent_id`
-- only ever points at such a row; that a category cannot itself have a parent
-- is enforced in the service layer, where the type of the prospective parent
-- is already known from the same read that validates the rest of a move.
--
-- ON DELETE SET NULL, not CASCADE: deleting a category must not delete every
-- channel that was ever inside it, only uncategorize them.
--
-- `position` is a contiguous 0..n-1 per sibling group, and there are exactly
-- two kinds of group: the categories of a server (one sequence), and the
-- channels of one parent, where the parent is a category or nothing at all
-- ("loose", above the first category). Types mix inside every channel group.
-- Until 2026-10 the loose group was split by type (text, voice, watch party
-- each numbered apart); `channel_top_level_unify_2026_10` below renumbered it
-- into one sequence in the old visual order, so a client that still filters
-- by type and sorts by position reads the same order it always did. See
-- `positionGroupTypes` in services/servers.ts and services/channel-layout.ts.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS parent_id UUID
  REFERENCES channels(id) ON DELETE SET NULL;

DO $$
BEGIN
  ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
  ALTER TABLE channels
    ADD CONSTRAINT channels_type_check
    CHECK (type IN ('text', 'voice', 'category'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_channels_parent
  ON channels (server_id, parent_id, position);

CREATE INDEX IF NOT EXISTS idx_server_members_user
  ON server_members (user_id);

-- Look up a user's rows across channels — the reverse of the (channel_id,
-- user_id) primary key, which cannot serve this direction.
CREATE INDEX IF NOT EXISTS idx_channel_members_user_channel
  ON channel_members (user_id, channel_id);

-- Redundant with existing UNIQUE constraints (server_invites.code is UNIQUE;
-- message_reactions' UNIQUE leads with message_id), so they only cost writes.
DROP INDEX IF EXISTS idx_server_invites_code;
DROP INDEX IF EXISTS idx_message_reactions_message;
DROP INDEX IF EXISTS idx_channel_members_user;

-- A pasted link's unfurl, cached by the URL itself rather than by the message
-- that posted it: the same link shared in ten channels costs one fetch, not
-- ten, and `server/src/lib/safe-fetch.ts` is the only thing in this process
-- ever allowed to make that fetch. `url_hash` is sha256 of the normalised URL
-- (see embeds.ts) rather than the URL itself as the key, so an absurdly long
-- URL cannot make this the row that breaks a btree entry size limit.
--
-- `failed` gets its own short TTL in the service layer rather than its own
-- column here: a site that was briefly down is worth retrying sooner than a
-- working unfurl is worth re-fetching, and that is a policy decision, not a
-- fact about the row.
CREATE TABLE IF NOT EXISTS link_embeds (
  url_hash TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('link', 'image')),
  title TEXT,
  description TEXT,
  site_name TEXT,
  image_url TEXT,
  image_width INTEGER,
  image_height INTEGER,
  failed BOOLEAN NOT NULL DEFAULT FALSE,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- `id` (not `(created_at, id)`) is the whole cursor: a BIGSERIAL is already a
-- strict total order matching insertion order, so unlike message history
-- there is no tie to break and no "cursor row was deleted" fragility — the
-- cursor is a bare integer, never a lookup of a row that retention may have
-- already purged.
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  -- SET NULL rather than CASCADE: the departed actor is exactly the fact an
  -- audit entry exists to preserve, so their account going away must not take
  -- the record of what they did with it.
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id UUID,
  reason TEXT,
  changes JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_server_id ON audit_log (server_id, id DESC);

-- Null means keep forever. Server-wide rather than per-channel for v1 — a
-- community that wants different windows per channel is a real but much
-- rarer request than "auto-clean this whole server after N days."
ALTER TABLE servers ADD COLUMN IF NOT EXISTS message_retention_days INTEGER;

DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_retention_positive;
  ALTER TABLE servers
    ADD CONSTRAINT servers_retention_positive
    CHECK (message_retention_days IS NULL OR message_retention_days > 0);
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Incoming webhooks: an external service POSTs Discord's own wire format
-- (`content`/`username`/`avatar_url`/`embeds`) to
-- `/api/webhooks/:id/:token` with no Clerk auth at all — `token` is the only
-- credential, so it has to be long and looked up by unique index, not
-- guessed. Deleting a webhook removes the row here but never the pseudo-user
-- it posted as (see the `users.is_webhook` comment) or the messages it sent —
-- Discord itself keeps a deleted webhook's history too.
CREATE TABLE IF NOT EXISTS webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  token TEXT NOT NULL,
  pseudo_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_webhooks_token ON webhooks (token);
CREATE INDEX IF NOT EXISTS idx_webhooks_channel ON webhooks (channel_id);

-- The rich-embed subset a webhook payload supplied (title/description/url/
-- color/fields/footer) — a wholly different concept from `link_embeds`,
-- which is the server's own automatic unfurl of a URL someone typed. A
-- webhook message can carry both: pasted a link (auto-unfurled) and been
-- sent with its own `embeds` array (this column) in the same request.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS webhook_embeds JSONB;

-- A server bot's action card (packages/shared/src/bots.ts): the plan waiting
-- for "sim", or what each step did. Written only by the bot runner; the body
-- keeps a plain-text copy for clients that do not draw it.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS bot_card JSONB;

-- Discord's own webhooks let a single execution override the display name
-- and avatar the webhook otherwise defaults to — one CI job posting as
-- "Build Bot" and another as "Deploy Bot" through the same token. Per
-- message rather than on the pseudo-user itself, since two executions of
-- the same webhook can each choose a different override.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS webhook_username TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS webhook_avatar_url TEXT;

-- Outgoing channel webhooks: pqp POSTs a signed event to a URL the owner
-- pasted, after a human message commits. A different table from `webhooks`
-- on purpose — incoming tokens and outgoing HMAC secrets are not the same
-- credential, and merging them would make a rotate of one look like a rotate
-- of the other.
CREATE TABLE IF NOT EXISTS outgoing_webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  -- Text-channel allowlist. Empty is refused at write time; the CHECK is the
  -- last line of defence if a caller skips that.
  channel_ids UUID[] NOT NULL,
  -- Authors whose messages must not fire this hook. For a helper that is a
  -- normal user (no is_bot yet): put their id here. is_bot / is_character /
  -- is_webhook are skipped for every hook without being listed.
  skip_user_ids UUID[] NOT NULL DEFAULT '{}',
  signing_secret TEXT NOT NULL,
  signing_secret_previous TEXT,
  previous_secret_expires_at TIMESTAMPTZ,
  auth_header_name TEXT,
  auth_header_value TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled', 'failing')),
  last_error TEXT,
  last_delivered_at TIMESTAMPTZ,
  disabled_reason TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT outgoing_webhooks_channel_ids_nonempty
    CHECK (cardinality(channel_ids) >= 1),
  CONSTRAINT outgoing_webhooks_auth_header_pair
    CHECK (
      (auth_header_name IS NULL AND auth_header_value IS NULL)
      OR (auth_header_name IS NOT NULL AND auth_header_value IS NOT NULL)
    ),
  CONSTRAINT outgoing_webhooks_auth_header_name_ok
    CHECK (
      auth_header_name IS NULL
      OR auth_header_name IN ('Authorization', 'X-Webhook-Secret', 'X-Api-Key')
    )
);
ALTER TABLE outgoing_webhooks
  ADD COLUMN IF NOT EXISTS skip_user_ids UUID[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_outgoing_webhooks_server
  ON outgoing_webhooks (server_id);
-- Channel delete finds every hook that lists the channel with `&&`. A GIN
-- index makes that an index lookup instead of a scan of the whole table.
CREATE INDEX IF NOT EXISTS idx_outgoing_webhooks_channel_ids
  ON outgoing_webhooks USING GIN (channel_ids);

-- Outbox + DLQ. `id` is the Standard Webhooks `webhook-id` and stays stable
-- across retries. UNIQUE (hook, message) so a double enqueue from a retrying
-- worker cannot fire the same event twice.
CREATE TABLE IF NOT EXISTS outgoing_webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outgoing_webhook_id UUID NOT NULL REFERENCES outgoing_webhooks(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL DEFAULT 'message.created',
  payload JSONB NOT NULL,
  message_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivering', 'delivered', 'dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_status_code INTEGER,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (outgoing_webhook_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_outgoing_webhook_deliveries_pending
  ON outgoing_webhook_deliveries (next_attempt_at)
  WHERE status IN ('pending', 'delivering');

-- SSO / enterprise domain join. Clerk performs the actual SAML/OIDC handshake,
-- so nothing here speaks SAML — what the app needs is the piece Clerk cannot
-- know: which pqp server a federated user should land in.
--
-- Only the *domain* is stored, never the address. It is all this feature needs,
-- and a domain is not personal data the way a mailbox is.
--
-- Written only from Clerk emails whose verification status is "verified".
-- An unverified address is self-asserted, so honouring one would let anyone
-- type `someone@acme.com` and walk into Acme's private server.
--
-- Every verified address contributes, not just the primary: someone whose
-- primary is personal and whose work address is a verified secondary would
-- otherwise be locked out of their own employer's server.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_domains TEXT[] NOT NULL DEFAULT '{}';

-- Null means the feature is off for this server (the default). When set, any
-- user whose verified `users.email_domain` matches exactly may join without an
-- invite. Exact match only — no subdomain or suffix matching, or `acme.com`
-- would also admit `acme.com.evil.test`.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS sso_email_domain TEXT;
CREATE INDEX IF NOT EXISTS idx_servers_sso_email_domain
  ON servers (sso_email_domain) WHERE sso_email_domain IS NOT NULL;

-- Public status page samples. One row per component per probe, which is what
-- turns "is it up right now" into a real uptime figure rather than a claim.
--
-- Deliberately not tied to any user or server: this is the only table whose
-- contents are readable without authenticating, so nothing about who uses the
-- instance may ever be recorded here.
CREATE TABLE IF NOT EXISTS status_samples (
  id BIGSERIAL PRIMARY KEY,
  component TEXT NOT NULL,
  ok BOOLEAN NOT NULL,
  latency_ms INTEGER,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_status_samples_component
  ON status_samples (component, checked_at DESC);

-- ---------------------------------------------------------------------------
-- Cluster-wide singletons and cluster-wide budgets
-- ---------------------------------------------------------------------------

-- One tick, one process. A timer in `index.ts` fires on EVERY process that
-- runs the entry point, so with two API machines the status probe ran twice a
-- minute and a blip on one machine read as 50% uptime for the whole service.
-- The claim below is what makes "once a minute" mean once: the UPDATE only
-- fires when the current lease has expired, so exactly one caller per tick
-- gets a row back and the losers do nothing.
CREATE TABLE IF NOT EXISTS singleton_leases (
  key            TEXT PRIMARY KEY,
  claimed_until  TIMESTAMPTZ NOT NULL,
  claimed_by     TEXT NOT NULL,
  claimed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Token buckets that have to hold across machines.
--
-- Deliberately NOT every limiter: the in-memory buckets in `lib/rate-limit.ts`
-- stay in memory, because a round trip on every chat message costs more than
-- the limit is worth (the banner in that file says so at length). This table
-- is for the handful of user-keyed budgets whose whole point is that they are
-- SMALL and the action is loud — ringing a DM, today. One row per
-- (bucket, subject); `tokens` is fractional and refilled from `updated_at` by
-- the same statement that spends it, so there is no separate refill job.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket      TEXT NOT NULL,
  subject     TEXT NOT NULL,
  tokens      DOUBLE PRECISION NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (bucket, subject)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_updated
  ON rate_limit_buckets (updated_at);

-- Reports: a member telling somebody whose job it is that a message or a person
-- needs looking at.
--
-- THE REPORT MUST OUTLIVE EVERYTHING IT POINTS AT. The first thing a moderator
-- does with a bad message is delete it, and the first thing the author does
-- when they see a report coming is the same — so `ON DELETE CASCADE` on
-- `reported_message_id` would destroy the evidence at exactly the moment it
-- starts to matter, and would hand anyone a one-click way to erase the record
-- of their own conduct. Every reference here is therefore `ON DELETE SET NULL`,
-- and the row carries its own copy of what it is about:
--
--   * `content_snapshot`  — the reported message body, verbatim, at report time.
--     This is the evidence. Copying user content into a second table is a real
--     privacy cost, which is why it is bounded to the *one* message that was
--     reported (never the surrounding thread) and why the sweep below exists.
--   * `subject_label` / `channel_label` — display names at report time, so a
--     queue still reads sensibly after a rename, a departure, or a delete.
--
-- The FKs are kept alongside the snapshots rather than replaced by them: while
-- the message still exists a moderator wants to jump to it in context, and
-- `message_id IS NULL AND content_snapshot IS NOT NULL` is precisely the
-- "reported content has since been deleted" state the queue renders.
--
-- WHERE A REPORT GOES IS A FACT ABOUT THE ROW, not a filter a later query has
-- to remember. `context_kind` is copied from `channels.kind` (or 'none' for a
-- report filed about a person with no place attached), and the CHECK below
-- pairs it with `server_id` in both directions, exactly the way
-- `channels_server_kind_check` pairs kind with server_id. A conversation report
-- therefore *cannot* carry a server_id, so the server-scoped queue query
-- (`WHERE server_id = $1`) can never return one however it is written later.
-- See the `channelVisibleSql` comment in services/users.ts: a conversation has
-- no role escape hatch, and neither does a report about one.
CREATE TABLE IF NOT EXISTS reports (
  id BIGSERIAL PRIMARY KEY,
  -- SET NULL rather than CASCADE, same reasoning as `audit_log.actor_id`: a
  -- reporter deleting their account must not wipe an open queue. The report is
  -- a record about somebody else's conduct, not about the reporter.
  reporter_id UUID REFERENCES users(id) ON DELETE SET NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('message', 'user')),
  context_kind TEXT NOT NULL CHECK (context_kind IN ('server', 'dm', 'group', 'none')),

  reported_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  -- The author of the reported message, or the person a user report is about.
  -- Always set at write time; null only once that account is gone.
  reported_user_id UUID REFERENCES users(id) ON DELETE SET NULL,

  server_id UUID REFERENCES servers(id) ON DELETE CASCADE,
  channel_id UUID REFERENCES channels(id) ON DELETE SET NULL,

  content_snapshot TEXT,
  subject_label TEXT,
  channel_label TEXT,

  reason TEXT NOT NULL,
  details TEXT,

  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'actioned', 'dismissed')),
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  resolution_note TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Exactly one subject, and it agrees with `subject_type`. A message report
  -- also names the author (in `reported_user_id`) so acting on the person is
  -- one click away; a user report has no message.
  CHECK (
    (subject_type = 'message') = (reported_message_id IS NOT NULL OR content_snapshot IS NOT NULL)
  ),
  -- Server context and server id imply each other. This is the constraint the
  -- DM-report permission rule rests on.
  CHECK ((context_kind = 'server') = (server_id IS NOT NULL)),
  -- A resolution is all-or-nothing: an entry that says "actioned" with nobody
  -- and no time attached is not an audit trail.
  CHECK (
    (status = 'open') = (resolved_at IS NULL)
  )
);

-- The server queue: open reports first, newest first, keyset-paginated on the
-- bare `id` — a BIGSERIAL is already a total order matching insertion, so the
-- cursor is an integer and never a lookup of a row that may have been resolved
-- since (the same reasoning as `audit_log`).
CREATE INDEX IF NOT EXISTS idx_reports_server_status
  ON reports (server_id, status, id DESC) WHERE server_id IS NOT NULL;

-- The instance queue: everything with no server, which is exactly the set no
-- server moderator may ever see.
CREATE INDEX IF NOT EXISTS idx_reports_instance_status
  ON reports (status, id DESC) WHERE server_id IS NULL;

-- "Show me what I reported", and the per-reporter flood cap.
CREATE INDEX IF NOT EXISTS idx_reports_reporter
  ON reports (reporter_id, id DESC);

-- Duplicate suppression, declared rather than checked-then-inserted: two taps
-- on a slow "Report" button are one report, and a script hammering the endpoint
-- gets a unique violation rather than a thousand rows in the queue.
--
-- Scoped to `status = 'open'` on purpose. Once a report is closed the same
-- person may report the same target again — that is a repeat offence, which is
-- the single most useful thing a queue can surface, not a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open_message_dedupe
  ON reports (reporter_id, reported_message_id)
  WHERE status = 'open' AND reported_message_id IS NOT NULL;

-- The same rule for user reports, with the context folded in so "this person,
-- in this server" and "this person, in that server" stay distinct. COALESCE is
-- what makes it work at all: NULLs are distinct to a unique index, so a bare
-- (reporter, user, server) index would let unlimited duplicates through for the
-- instance-queue case where server_id is null.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open_user_dedupe
  ON reports (
    reporter_id,
    reported_user_id,
    COALESCE(server_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE status = 'open' AND subject_type = 'user';

-- Spill space for cluster-bus frames that do not fit in a NOTIFY payload.
--
-- Postgres refuses a NOTIFY payload of 8000 bytes or more, and real frames do
-- exceed that: a 4000-character message body is up to ~16KB of UTF-8 before
-- JSON escaping, and a webhook message can carry ten embeds. The publisher
-- writes the frame here and notifies its id in the same statement; every other
-- instance reads it back by id. See `server/src/lib/bus-postgres.ts`.
--
-- Rows live for seconds and are swept on a timer — this is a mailbox, not
-- storage, and nothing may ever be recovered from it after the fact. Unused
-- entirely unless CLUSTER_BUS=postgres.
CREATE TABLE IF NOT EXISTS cluster_bus_payloads (
  id UUID PRIMARY KEY,
  payload TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cluster_bus_payloads_created
  ON cluster_bus_payloads (created_at);

-- ---------------------------------------------------------------------------
-- Voice registry (docs/plans/MULTI_INSTANCE_VOICE.md, section 4.1)
-- ---------------------------------------------------------------------------
--
-- The voice peer map made shared, so two API instances can agree on a room.
-- Every table here is written only when VOICE_REGISTRY=postgres; with the flag
-- off (the default) `ws/voice.ts` never touches them and they sit empty. All
-- additive, so a rollback is "set the flag off", never a schema change.
--
-- M1 made these rows a write-through copy of the in-process map in
-- `ws/voice.ts` plus the one decision that has to be atomic across
-- instances, the room's transport pin. M2 made them the roster: with the
-- flag on, `voice-roster` frames are built from `voice_peers`, and the
-- watch party lives in `voice_rooms.watch_party` (its `rev` is the
-- contract's logical clock; a write only lands when it outranks the row).

-- One row per occupied voice room. Row exists iff the room has a peer row;
-- the last peer's delete removes it in the same statement (see
-- `deleteVoicePeer` in server/src/voice/registry.ts).
CREATE TABLE IF NOT EXISTS voice_rooms (
  channel_id        UUID PRIMARY KEY,
  transport         TEXT NOT NULL CHECK (transport IN ('mesh', 'livekit')),
  watch_party       JSONB,
  watch_party_rev   BIGINT NOT NULL DEFAULT 0,
  music             JSONB,
  music_rev         BIGINT NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- The music queue is the watch party's twin: same contract (`rev` wins, ties
-- break on `actorId`), same two columns, same rule that a write only lands
-- when it outranks the row. Added after the table existed, so an existing
-- deployment picks them up here rather than in a migration.
ALTER TABLE voice_rooms ADD COLUMN IF NOT EXISTS music JSONB;
ALTER TABLE voice_rooms ADD COLUMN IF NOT EXISTS music_rev BIGINT NOT NULL DEFAULT 0;
-- The room's SFU region (`server/src/voice/regions.ts`), pinned with the
-- transport at first join and never changed while the room is occupied. NULL
-- is the home region: every room pinned before regions existed, and every
-- room on a deployment without `LIVEKIT_REGIONS`, which never writes it.
ALTER TABLE voice_rooms ADD COLUMN IF NOT EXISTS sfu_region TEXT;
-- The room's own clock, which is NOT `music->>'positionMs'`: that is the
-- last sample anybody seated sent, and the server clamps a non-manager's
-- sample against this rather than trusting it. Both instances are on one
-- box and share a clock, so `music_anchor_at` is server time. NULL means
-- no anchor yet (a fresh process that has only read the row), and the
-- clamp and the clock-based end-of-track gate both stand down until a
-- trusted write sets one.
ALTER TABLE voice_rooms ADD COLUMN IF NOT EXISTS music_anchor_ms BIGINT;
ALTER TABLE voice_rooms ADD COLUMN IF NOT EXISTS music_anchor_at TIMESTAMPTZ;

-- One row per voice peer anywhere in the cluster. `instance_id` says which
-- process holds the socket; `orphaned_at` is set when that socket closed and
-- the seat is being held for a resume.
CREATE TABLE IF NOT EXISTS voice_peers (
  peer_id                UUID PRIMARY KEY,
  channel_id             UUID NOT NULL REFERENCES voice_rooms(channel_id) ON DELETE CASCADE,
  user_id                UUID NOT NULL,
  instance_id            UUID NOT NULL,
  display_name           TEXT NOT NULL,
  avatar_url             TEXT,
  muted                  BOOLEAN NOT NULL DEFAULT FALSE,
  deafened               BOOLEAN NOT NULL DEFAULT FALSE,
  sharing_screen         BOOLEAN NOT NULL DEFAULT FALSE,
  listening_music        BOOLEAN NOT NULL DEFAULT TRUE,
  camera_stream_id       TEXT,
  screen_audio_stream_id TEXT,
  can_speak              BOOLEAN NOT NULL DEFAULT TRUE,
  can_stream             BOOLEAN NOT NULL DEFAULT TRUE,
  can_resume             BOOLEAN NOT NULL DEFAULT FALSE,
  orphaned_at            TIMESTAMPTZ,
  joined_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_voice_peers_channel ON voice_peers (channel_id);
CREATE INDEX IF NOT EXISTS idx_voice_peers_user ON voice_peers (user_id);
CREATE INDEX IF NOT EXISTS idx_voice_peers_instance ON voice_peers (instance_id);
-- STREAM split landed after M1 created this table. Existing rows keep
-- presenting (the old Speak bit covered camera and share).
ALTER TABLE voice_peers ADD COLUMN IF NOT EXISTS can_stream BOOLEAN NOT NULL DEFAULT TRUE;
-- Who is playing the room's music. Default TRUE: a fresh player is on, and
-- a client that predates `set-music-listening` never turns it off.
ALTER TABLE voice_peers ADD COLUMN IF NOT EXISTS listening_music BOOLEAN NOT NULL DEFAULT TRUE;

-- A moderator's mute on one person in one room, the cluster's copy of
-- `roomServerMutes` in server/src/ws/voice.ts. Keyed on the (room, user)
-- pair and not on the peer row, because the sanction is on the person and a
-- peer is a seat: a rejoin mints a new seat and must come back muted. The
-- room's lifetime is the sanction's: the row cascades away with the room
-- row, exactly as the in-process map is cleared when the last peer leaves.
CREATE TABLE IF NOT EXISTS voice_server_mutes (
  channel_id  UUID NOT NULL REFERENCES voice_rooms(channel_id) ON DELETE CASCADE,
  user_id     UUID NOT NULL,
  muted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, user_id)
);

-- One raised hand: the (room, person) pair and the instant the hand went up,
-- the cluster's copy of `roomRaisedHands` in server/src/ws/voice.ts.
--
-- `raised_at` is the ORDER. It is stamped by the database and not by the
-- raiser's client, so two API machines reading one Postgres agree on who was
-- first without trusting either machine's wall clock, and a person cannot
-- jump the queue by lying about when they clicked.
--
-- Keyed like the mute above, on the person rather than on the peer row: a
-- socket blip reattaches one seat and a refresh inside the orphan window
-- mints another, and neither is leaving the room. Leaving IS leaving, so
-- `ws/voice.ts` deletes the row when the person's last seat in the room goes,
-- and the row cascades with the room when the call is over.
CREATE TABLE IF NOT EXISTS voice_raised_hands (
  channel_id  UUID NOT NULL REFERENCES voice_rooms(channel_id) ON DELETE CASCADE,
  user_id     UUID NOT NULL,
  raised_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, user_id)
);

-- Audience mode ("Modo plateia", docs/plans/AUDIENCE_MODE.md): a running call
-- turned into a stage. One row while it is on. It belongs to the CALL, so it
-- cascades with the room row, which goes when the last seat does: a forgotten
-- audience mode cannot outlive the call it was turned on in. Two tables rather
-- than columns on `voice_rooms`, so shipping it never takes ACCESS EXCLUSIVE
-- on the hottest voice table (CLAUDE.md pitfall 22), and so the lifetime is
-- stated by the cascade chain: the room goes, the mode goes; the mode goes,
-- every invitation goes.
CREATE TABLE IF NOT EXISTS voice_audience_mode (
  channel_id  UUID PRIMARY KEY REFERENCES voice_rooms(channel_id) ON DELETE CASCADE,
  enabled_by  UUID NOT NULL,
  enabled_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- People a host let speak while audience mode is on. Keyed on the person,
-- like a raised hand: a socket blip or a refresh inside the resume window
-- keeps it, leaving the call drops it (`ws/voice.ts`).
CREATE TABLE IF NOT EXISTS voice_audience_speakers (
  channel_id  UUID NOT NULL REFERENCES voice_audience_mode(channel_id) ON DELETE CASCADE,
  user_id     UUID NOT NULL,
  granted_by  UUID NOT NULL,
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, user_id)
);

-- Hung-up ids that must not be reconstructed for the resume token's life. The
-- in-process `retiredPeerIds` map is the same fact for one instance; this is
-- it for the cluster.
CREATE TABLE IF NOT EXISTS voice_retired_peers (
  peer_id     UUID PRIMARY KEY,
  retired_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Instance liveness. A row whose heartbeat is older than the TTL is a dead
-- instance. `config_hash` is a digest of the LiveKit URL and key id so two
-- instances on different secrets are visible in the logs, never silently split.
CREATE TABLE IF NOT EXISTS voice_instances (
  instance_id   UUID PRIMARY KEY,
  config_hash   TEXT NOT NULL,
  heartbeat_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- What this instance was holding at its last heartbeat: open sockets, seated
-- voice peers, live HLS sessions, pool pressure. Nullable and written by the
-- same statement as the beat, so it costs no extra round trip and an instance
-- that has not beaten since the column was added simply reads NULL.
--
-- It exists because every counter on `GET /api/admin/metrics` is a property of
-- ONE process. With two machines behind one hostname the dashboard shows
-- whichever machine the request happened to land on, so "412 sockets" is half
-- the truth and refreshing flips between two numbers. `readClusterSnapshot`
-- sums these rows over the live instances; the endpoint keeps the local
-- reading as `runtime` and adds the sum as `cluster`.
ALTER TABLE voice_instances ADD COLUMN IF NOT EXISTS snapshot JSONB;

-- Singleton work: SFU re-sweeps that must run on exactly one instance. Created
-- in M1 so the schema is complete; claimed and ticked from M4 on.
CREATE TABLE IF NOT EXISTS voice_resweeps (
  key           TEXT PRIMARY KEY,
  scope         JSONB NOT NULL,
  evicted_at    TIMESTAMPTZ NOT NULL,
  until         TIMESTAMPTZ NOT NULL,
  claimed_until TIMESTAMPTZ NOT NULL DEFAULT 'epoch'
);

-- ---------------------------------------------------------------------------
-- Self-serve account deletion (LGPD art. 18, IV / VI)
-- ---------------------------------------------------------------------------

-- Set the instant a deletion is committed to, and cleared only by the row
-- ceasing to exist. It is the crash marker that makes `DELETE /api/me`
-- recoverable rather than a half-deleted account.
--
-- THE ORDER IS: stamp this column → delete the Clerk user → delete this row.
-- Every place that sequence can be interrupted leaves a row that still carries
-- this stamp, and `sweepPendingAccountDeletions` (services/account.ts) finishes
-- the job on a timer. Without the column there is nothing to find: a process
-- that dies between the Clerk call and the local DELETE would leave an account
-- that can never sign in again and whose data nobody knows to remove.
--
-- Nullable, with no default, so it costs an existing table nothing and every
-- account that has not asked to be deleted reads NULL.
ALTER TABLE users ADD COLUMN IF NOT EXISTS deletion_started_at TIMESTAMPTZ;

-- Partial, over the handful of rows mid-deletion at any moment — the sweeper is
-- the only reader and a full index would carry every account for nothing.
CREATE INDEX IF NOT EXISTS idx_users_deletion_started
  ON users (deletion_started_at) WHERE deletion_started_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Temporary sanctions — timeouts
-- ---------------------------------------------------------------------------
--
-- The middle of the enforcement ladder. Everything about this table follows
-- from one requirement: A TIMEOUT MUST BE CORRECT WITHOUT A SWEEPER.
--
-- `expires_at` is the whole mechanism. Every read in services/sanctions.ts
-- carries `AND expires_at > NOW()`, so a timeout ends at the instant it says it
-- ends whether or not any background job is running, whether or not the process
-- restarted, and whether or not a replica's timer fired. The alternative — an
-- `active` boolean flipped by a cron — is wrong in the one direction that
-- matters: a sweeper that is late keeps somebody silenced past their sentence,
-- and nobody is watching for that failure because it looks exactly like the
-- feature working. `pruneExpiredTimeouts` exists, is called on the same daily
-- timer as the audit prune, and is *only* disk hygiene; deleting it would
-- change nothing about who may speak.
--
-- ONE ROW PER (SERVER, USER), not an append-only log of every sanction ever.
-- The primary key is the pair, and re-timing somebody out replaces the row.
-- Two reasons: the enforcement question is "is this person timed out right
-- now", and a history table forces every read to answer "which of these five
-- rows is the live one" — a question with a wrong answer. History lives in
-- `audit_log` (`member.timeout` / `member.timeout_lift`), which is where the
-- rest of this product's moderation history already lives and which is already
-- pruned at 90 days.
--
-- `issued_by` is `ON DELETE SET NULL` for the same reason `server_bans.banned_by`
-- is: the row is a fact about the *sanctioned* person and about the server, and
-- a moderator deleting their account must not silently un-silence everybody
-- they ever acted on. `user_id` is CASCADE, because a timeout on an account
-- that no longer exists is not a fact about anything.
CREATE TABLE IF NOT EXISTS member_timeouts (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issued_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, user_id)
);

-- The enforcement lookup, which runs on the hot path of every WebSocket send
-- and every server-scoped HTTP write. Leading with `user_id` rather than
-- reusing the primary key is deliberate: the channel- and message-scoped
-- variants of the query join `channels`/`messages` to reach a server id, so
-- Postgres wants to start from the one column the query always has in hand.
CREATE INDEX IF NOT EXISTS idx_member_timeouts_user
  ON member_timeouts (user_id, expires_at);

-- Indexes that exist for the *delete*, not for a read.
--
-- `DELETE FROM users WHERE id = $1` fires every ON DELETE CASCADE / SET NULL
-- referencing this table, and Postgres does not index a referencing column for
-- you. Un-indexed, each of those is a sequential scan of the whole child table,
-- so deleting one account reads every message, every reaction and every audit
-- entry on the instance — inside one transaction. These five cover the children
-- that actually grow without bound; the rest (bans, invites, webhooks, dm_pairs,
-- reports) are small enough that a scan is cheaper than the index would be.
--
-- The messages one is deliberately `(author_id, created_at, id)` rather than
-- `(author_id)`: `GET /api/me/export` keyset-paginates one person's messages on
-- exactly that tuple, so the same index serves both halves of art. 18.
CREATE INDEX IF NOT EXISTS idx_messages_author_created
  ON messages (author_id, created_at, id);

-- `(created_at)` alone: the operator metrics (`GET /api/admin/metrics`) ask
-- "how many messages in the last 24/48 hours, by hour" with no channel or
-- author in the predicate, which neither index above can serve. Small, and
-- the only thing standing between that endpoint and a full scan per refresh.
CREATE INDEX IF NOT EXISTS idx_messages_created
  ON messages (created_at);
CREATE INDEX IF NOT EXISTS idx_message_reactions_user
  ON message_reactions (user_id);
CREATE INDEX IF NOT EXISTS idx_message_attachments_uploader
  ON message_attachments (uploader_id);
CREATE INDEX IF NOT EXISTS idx_channel_reads_user
  ON channel_reads (user_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor
  ON audit_log (actor_id) WHERE actor_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- push  — Web Push subscriptions + APNs device tokens (services/push.ts)
-- ---------------------------------------------------------------------------
--
-- One row per *device registration*, whichever transport reaches it. The
-- identity column is UNIQUE across users, not per user: a browser profile holds
-- exactly one subscription and a phone holds exactly one APNs token, and if
-- another account signs in on that device the registration must follow the
-- account — two rows would push one person's mentions to whoever holds the
-- phone now.
--
-- Rows are capped per user (MAX_PUSH_SUBSCRIPTIONS_PER_USER, enforced on
-- insert) and garbage-collected on the vendor's own signal: a 404/410 from a
-- push service, or 410 Unregistered / 400 BadDeviceToken from APNs, deletes the
-- row. Nothing else prunes them, because nothing else knows a registration is
-- dead.
--
-- The p256dh/auth values are the browser-generated *public* encryption
-- parameters from PushSubscription.getKey() — no message content is ever
-- stored here, and neither the VAPID private key nor the APNs signing key ever
-- leaves the environment.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- APNs arrives as a SECOND SHAPE IN THE SAME TABLE rather than a table of its
-- own. The whole point of the arrangement in services/push.ts is that the
-- decision "who deserves to hear about this" is made once and the last mile
-- fans out by platform; a second table would mean a second query on every
-- fan-out and two places that could disagree about the per-user cap.
--
-- So: `platform` is the discriminant, and the CHECK below is what makes it a
-- real one instead of a hint. A `web` row is the original shape. An `apns` row
-- carries a device token and nothing else — no endpoint (there is no URL), no
-- keys (APNs bodies are plain JSON over TLS; see services/apns.ts).
--
-- The three DROP NOT NULLs are what an existing deployment needs and are
-- replay-safe: dropping a constraint that is already absent is a no-op. They
-- are also why the CHECK exists — without it, relaxing those columns for the
-- APNs shape would have quietly permitted a `web` row with no endpoint, which
-- is a row that can never be sent to and never be cleaned up.
ALTER TABLE push_subscriptions
  ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'web';
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS token TEXT;
ALTER TABLE push_subscriptions ALTER COLUMN endpoint DROP NOT NULL;
ALTER TABLE push_subscriptions ALTER COLUMN p256dh DROP NOT NULL;
ALTER TABLE push_subscriptions ALTER COLUMN auth DROP NOT NULL;

-- DROP-then-ADD, the same shape every other constraint in this file uses: the
-- rule is stated once, here, and editing it re-applies it on the next boot
-- instead of leaving an old version in place.
-- FCM (native Android) is a THIRD shape in the same table, and it is the same
-- shape as APNs: an opaque device token and nothing else. It is a separate
-- `platform` value rather than a shared "token" one because the delivery code
-- routes on it (an APNs token goes to Apple, an FCM token to Google) and
-- because the two live in separate partial unique indexes below, so a token
-- string that happened to be valid on both providers is still two rows.
ALTER TABLE push_subscriptions
  DROP CONSTRAINT IF EXISTS push_subscriptions_platform_shape;
ALTER TABLE push_subscriptions
  ADD CONSTRAINT push_subscriptions_platform_shape CHECK (
    (platform = 'web'
      AND endpoint IS NOT NULL AND p256dh IS NOT NULL AND auth IS NOT NULL
      AND token IS NULL)
    OR
    (platform IN ('apns', 'fcm')
      AND token IS NOT NULL
      AND endpoint IS NULL AND p256dh IS NULL AND auth IS NULL)
  );

-- The APNs half of "one row per device". A partial UNIQUE index rather than a
-- column constraint, because the `endpoint` uniqueness already permits many
-- NULLs and this must do the same for the many `web` rows whose token is null.
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_token
  ON push_subscriptions (token) WHERE platform = 'apns';

-- The FCM half, its own partial index for the same reason — and separate from
-- the APNs one so `ON CONFLICT (token) WHERE platform = 'fcm'` has an index to
-- infer, and so an FCM token and an APNs token are never the same row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_fcm_token
  ON push_subscriptions (token) WHERE platform = 'fcm';

-- The send-time lookup ("every subscription these offline users hold") and the
-- account-deletion cascade both start from user_id.
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
  ON push_subscriptions (user_id);

-- ---------------------------------------------------------------------------
-- friends
-- ---------------------------------------------------------------------------
--
-- ONE ROW PER UNORDERED PAIR, exactly the `dm_pairs` arrangement and for the
-- same reason: the primary key on the sorted pair IS the uniqueness guarantee,
-- so two people who friend-request each other in the same instant race to one
-- row instead of creating two half-relationships that would each need the
-- other consulted to answer "are these two friends".
--
-- `status` is the whole lifecycle: a request is a `pending` row, a friendship
-- is an `accepted` one, and a decline / cancel / unfriend is the row's
-- DELETION. Declined requests are deliberately not tombstoned: keeping them
-- would make one mis-click of "decline" permanent, and the defence against a
-- re-request pest is the rate limit and the block below, not a graveyard
-- every send has to consult.
--
-- `requested_by` records direction — who has to accept — and is meaningful in
-- both states (after acceptance it is "who asked first", which the UI does not
-- currently show but costs nothing to keep true). It carries NO foreign key on
-- purpose: the CHECK pins it to one of the pair columns, both of which already
-- cascade on user deletion, so an FK of its own would only add a third cascade
-- scan (and the index to serve it) for an integrity the CHECK provides
-- transitively.
CREATE TABLE IF NOT EXISTS friendships (
  low_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  high_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted')),
  requested_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  PRIMARY KEY (low_user_id, high_user_id),
  CHECK (low_user_id < high_user_id),
  CHECK (requested_by = low_user_id OR requested_by = high_user_id),
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL))
);

-- Every read asks "rows this user is on either side of". The primary key
-- serves the low side; this serves the high side. Same pair of shapes as
-- user_blocks and its reverse index.
CREATE INDEX IF NOT EXISTS idx_friendships_high
  ON friendships (high_user_id, low_user_id);

-- The outgoing-pending cap in services/friends.ts counts
-- `WHERE requested_by = ? AND status = 'pending'` on every send. Partial,
-- because accepted rows can only grow and the cap never reads them.
CREATE INDEX IF NOT EXISTS idx_friendships_outgoing_pending
  ON friendships (requested_by) WHERE status = 'pending';

-- A BLOCK ENDS THE FRIENDSHIP AT THE STORAGE LAYER, in every state and both
-- directions, silently. Enforced here rather than in services/blocks.ts so it
-- holds for every path that will ever write a block — the API route today,
-- anything added later — without each one having to remember friendships
-- exist. The row is DELETED, not suspended: unblocking must not resurrect a
-- friendship (or worse, a pending request) the block was supposed to have
-- killed, and a surviving row would also be a way to prove, after an unblock,
-- that a block had happened. The send path in services/friends.ts carries the
-- matching no-block predicate inside its INSERT, which closes the race this
-- trigger cannot see: a request written a moment after the block landed.
CREATE OR REPLACE FUNCTION friendships_end_on_block() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM friendships
  WHERE low_user_id = LEAST(NEW.user_id, NEW.blocked_user_id)
    AND high_user_id = GREATEST(NEW.user_id, NEW.blocked_user_id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_friendships_end_on_block ON user_blocks;
CREATE TRIGGER trg_friendships_end_on_block
  AFTER INSERT ON user_blocks
  FOR EACH ROW EXECUTE FUNCTION friendships_end_on_block();

-- threads
--
-- A THREAD IS A CHANNEL: `type = 'thread'`, `kind = 'server'` (it lives inside
-- a server, so `channels_server_kind_check` holds), `parent_id` pointing at
-- the text channel it was started in, and `thread_root_message_id` pointing at
-- the message it grew out of. Choosing a channel row over a
-- `messages.thread_root_id` self-reference is the load-bearing decision:
-- retention, search, unread cursors, mentions, attachments, timeouts,
-- reporting and the fan-out audience are all keyed by channel id, so every one
-- of them covers threads by construction instead of needing its own patch —
-- and every patch skipped is a leak that cannot happen.
--
-- VISIBILITY FOLLOWS THE PARENT. A thread row is never `is_private` itself and
-- never has `channel_members` of its own; `channelVisibleSql` in
-- services/users.ts evaluates the privacy disjunction against the *parent* row
-- when `type = 'thread'`. A thread whose parent is gone (`parent_id` nulled by
-- the parent's ON DELETE SET NULL) therefore FAILS CLOSED — no parent, no
-- answer, invisible to everyone — though `deleteChannel` deletes child threads
-- explicitly so that state is a crash-window artifact, not a steady state.
--
-- `parent_id` is the same column categories use, with the same meaning ("the
-- channel this row sits under"); a thread's parent is a text channel where a
-- text channel's parent is a category. Threads never nest — the service layer
-- refuses to start a thread from a message that already lives in one, which
-- keeps the parent lookup in the visibility predicate one level deep.

DO $$
BEGIN
  ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
  ALTER TABLE channels
    ADD CONSTRAINT channels_type_check
    CHECK (type IN ('text', 'voice', 'category', 'thread'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- The anchor. ON DELETE SET NULL, matching reply_to_id: deleting the origin
-- message must not take the conversation that grew out of it. The thread keeps
-- its name and its messages; only the chip's home is gone.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS thread_root_message_id UUID
  REFERENCES messages(id) ON DELETE SET NULL;

-- One thread per message, enforced where the race actually happens: two people
-- tapping "start thread" on the same message collide on this index and the
-- loser reads the winner's row (`ON CONFLICT ... DO NOTHING` in
-- services/threads.ts). Partial, because almost no channel row is a thread.
CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_thread_root
  ON channels (thread_root_message_id)
  WHERE thread_root_message_id IS NOT NULL;

-- Only threads carry an anchor. Deliberately one-directional (not an equality
-- check): the SET NULL above means a thread legitimately outlives its anchor,
-- so `type = 'thread' AND thread_root_message_id IS NULL` must stay legal.
DO $$
BEGIN
  ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_thread_root_check;
  ALTER TABLE channels
    ADD CONSTRAINT channels_thread_root_check
    CHECK (type = 'thread' OR thread_root_message_id IS NULL);
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Who is in a thread, where an action said so. Membership is otherwise
-- derived (spoke in it, or wrote the message it grew out of; see
-- `listActiveThreadsByParent`), and this row is the explicit override on top:
-- `joined = TRUE` for starting a thread or tapping Join, `joined = FALSE` for
-- Leave. A leave hides the thread from this person's sidebar until they speak
-- in it again after `updated_at`, which is Discord's "rejoin by replying".
-- Per person on purpose: leaving changes nobody else's list.
CREATE TABLE IF NOT EXISTS thread_memberships (
  thread_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (thread_id, user_id)
);

-- Deleting an account cascades here by user_id, which the primary key does
-- not lead with. Without this that cascade is a scan of the whole table.
CREATE INDEX IF NOT EXISTS idx_thread_memberships_user
  ON thread_memberships (user_id);

-- Slow mode: seconds a member must wait between sends in this channel.
-- 0 is off. Ceiling is Discord's 6 hours. DMs stay 0 and have no control.
-- Every server channel a message can land in reads this: text, thread, voice
-- and watch_party all carry a chat, and a voice room during a busy call is
-- exactly where the flooding happens. A category is the only exclusion,
-- because nothing is ever posted into one. A thread reads its own row
-- (no inherit in v1). The clock itself is `channel_slowmode_sends`, at the
-- end of this file.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS slowmode_seconds INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_slowmode_seconds_check;
  ALTER TABLE channels
    ADD CONSTRAINT channels_slowmode_seconds_check
    CHECK (slowmode_seconds BETWEEN 0 AND 21600);
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Per-channel voice transport override. NULL is "automatic": the server picks
-- mesh for a small server (fewer than 10 members) and the SFU for a large one
-- or a listed community (see voice/transport-policy.ts). 'livekit' forces the
-- SFU regardless of member count (a streamer's server with five members and a
-- public stream), 'mesh' forces peer-to-peer. Without LIVEKIT_* configured the
-- value is kept but every room stays mesh. Read once, when a room's first peer
-- joins; a live call never changes transport.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS voice_transport TEXT
  CHECK (voice_transport IN ('mesh', 'livekit'));
-- The operator's SFU region override for this channel (`voice/regions.ts`),
-- set from the dashboard. NULL is automatic (the first joiner's country). Not
-- a CHECK against a list: the region list is configuration, and an id that
-- is no longer configured simply reads as automatic.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS sfu_region TEXT;

-- There is deliberately NO last_activity_at column and NO archival sweeper.
-- "Archived" is computed at read time from the thread's newest message (an
-- index-only lookup on idx_messages_channel_created), so a thread un-archives
-- itself by receiving a message and nothing can ever be late to flip a flag.
-- See THREAD_AUTO_ARCHIVE_DAYS in @pqp/shared.

-- ---------------------------------------------------------------------------
-- Communities: the public, joinable half of a server
-- ---------------------------------------------------------------------------
--
-- A community is not a new kind of row. It is a `servers` row with `is_community`
-- set, which puts it in a directory anyone signed in can browse and lets anyone
-- browsing join without an invite. Channels, messages, roles, bans and invites
-- are untouched — the whole feature is a listing plus a join path.
--
-- WHY THESE COLUMNS EXIST BEHIND A FLAG. `COMMUNITIES_ENABLED` gates every route
-- that reads or writes them; with it unset (the default, and the only value
-- production has today) these columns are dead weight and nothing can set them.
-- That is on purpose, and the reason is legal rather than aesthetic. See
-- docs/research/communities-orkut.html §08: the STF's 26 June 2025 ruling left
-- e-mail, private meetings and instant messaging inside Art. 19's shelter, and
-- a public directory of joinable rooms is precisely what moves an instance out
-- of it. The schema can land ahead of that decision; the routes must not.

-- TWO SWITCHES, NOT ONE, and the pair is the whole of this block.
--
-- `is_community` is THE PUBLIC ADDRESS: the server has a page at
-- `pqp.gg/c/<slug>` that anybody on the internet can read, and anybody holding
-- that link can walk in with one tap. It is what an owner turns on to hand a
-- link to an audience they already have.
--
-- `is_community_listed` is THE DIRECTORY: on top of the address, the room is
-- browsable and searchable by every signed-in account, so strangers who were
-- sent nothing can find it. That is the half with the legal weight — it is what
-- moves the instance into "platform hosting public content" — and it is the
-- half only the owner can flip.
--
-- Listing implies an address: the CHECK below refuses `is_community_listed`
-- without `is_community`, because a directory card whose share button leads
-- nowhere is not a listing anybody can act on.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS is_community BOOLEAN NOT NULL DEFAULT FALSE;

-- ONE-SHOT, AND IT MUST STAY ONE-SHOT. Every community that was listed before
-- this column existed was listed under the old single switch, so it keeps both
-- halves and nothing about it changes: same directory card, same address, same
-- links.
--
-- The backfill runs INSIDE the "column did not exist" branch, unlike the slug
-- backfill further down which is idempotent by its own NULL predicate. A
-- standalone `UPDATE ... WHERE is_community AND NOT is_community_listed` would
-- look equivalent and would re-list, on every boot, every community whose owner
-- had deliberately turned the directory off — silently undoing the one decision
-- this whole change exists to give them.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'servers'
       AND column_name = 'is_community_listed'
  ) THEN
    ALTER TABLE servers
      ADD COLUMN is_community_listed BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE servers SET is_community_listed = TRUE WHERE is_community;
    RAISE NOTICE 'pqp: carried % listing(s) onto is_community_listed',
      (SELECT COUNT(*) FROM servers WHERE is_community_listed);
  END IF;
END $$;

-- A listing with no public address is not reachable from its own card, and an
-- address it could not hold is how a directory grows dead links. Wrapped like
-- every other CHECK here so a boot against a database that somehow holds such a
-- row cannot abort the rest of the schema.
DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_community_listed_needs_address;
  ALTER TABLE servers
    ADD CONSTRAINT servers_community_listed_needs_address
    CHECK (NOT is_community_listed OR is_community);
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- One line, owner-written. NULL is legal and common — half of Orkut's own
-- directory was a name and nothing else, and a card falls back to the name.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_tagline TEXT;

-- The paragraph on `/c/<slug>` and the in-app Overview header. NULL is
-- normal; tagline stays the joke. Cap is enforced in the API
-- (`COMMUNITY_ABOUT_MAX_LENGTH`); the CHECK is the last line of defence.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_about TEXT;

-- Official-link chips. Empty array, never null, so a reader never has to
-- model "unset" as a fourth state. The API re-parses every URL on write.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_links JSONB NOT NULL DEFAULT '[]'::jsonb;

-- One featured 16:9 on the public poster: youtube / twitch / image.
-- Embed URL for the first two; `community_featured_url` / `_key` for an
-- uploaded image, same claim dance as the banner. All four go null together
-- when the slot is cleared.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_featured_kind TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_featured_embed_url TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_featured_url TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_featured_key TEXT;

DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_community_about_length;
  ALTER TABLE servers
    ADD CONSTRAINT servers_community_about_length
    CHECK (community_about IS NULL OR char_length(community_about) <= 2000);
EXCEPTION
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_community_featured_kind_check;
  ALTER TABLE servers
    ADD CONSTRAINT servers_community_featured_kind_check
    CHECK (community_featured_kind IS NULL
           OR community_featured_kind IN ('youtube', 'twitch', 'image'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- A slug from COMMUNITY_CATEGORIES in @pqp/shared, defaulted rather than
-- nullable so the directory's category filter never has to model "uncategorised"
-- as a fourth state alongside "all", "this one" and "none of these".
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_category TEXT NOT NULL DEFAULT 'geral';

-- The list is duplicated from @pqp/shared on purpose: the schema is the last
-- line of defence for a value the API layer is supposed to have validated, and
-- a CHECK that merely says "some text" defends nothing. Adding a slug means
-- editing both; that friction is the feature. REMOVING one would fail this block
-- (rows already carry it), leave the previous constraint standing, and strand
-- those servers — retire a category by hiding its chip in the client instead.
DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_community_category_check;
  ALTER TABLE servers
    ADD CONSTRAINT servers_community_category_check
    CHECK (community_category IN (
      'games', 'musica', 'futebol', 'estudos', 'anime',
      'tech', 'humor', 'series-filmes', 'corre', 'geral'
    ));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- The language the room is held in — the directory's second filter axis.
--
-- NOT A CATEGORY, and not a locale. See `COMMUNITY_LANGUAGES` in @pqp/shared for
-- the argument in full; the short version is that an English football server
-- belongs on the `futebol` shelf next to the Portuguese ones, so language has to
-- be something you narrow by *after* picking a subject rather than instead of
-- picking one. Two axes, one filter each.
--
-- NOT NULL DEFAULT 'pt' for the same reason `community_category` is defaulted
-- rather than nullable: a filter with three states ("all", "this one", "unset")
-- is a filter whose third state nobody can name in the UI. This is a Brazilian
-- instance; a row that never thinks about this column is Portuguese.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_language TEXT NOT NULL DEFAULT 'pt';

-- Same shape, and the same argument, as the category CHECK above: the list is
-- duplicated from @pqp/shared on purpose, because a constraint that says "some
-- text" defends nothing against an API layer that was supposed to have
-- validated. Wrapped in the same DO block so a boot against a database whose
-- rows predate the column cannot abort the rest of the schema.
DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_community_language_check;
  ALTER TABLE servers
    ADD CONSTRAINT servers_community_language_check
    CHECK (community_language IN ('pt', 'en'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- THE OPERATOR'S KILL SWITCH, AND IT IS NOT THE OWNER'S.
--
-- Set by whoever holds the DATABASE_URL, with one UPDATE, and reachable by no
-- in-app write path at all — there is deliberately no route, no role and no
-- setting that flips it. It exists because a community owner must not be able to
-- shelter their own listing from the person answering for the instance: the
-- research doc's §08 timeline is what happens when the only remedy available is
-- asking the owner nicely, and "Mate Um Negro, Ganhe Um Brinde" is what the
-- owner does with that remedy.
--
-- Suspending TAKES BOTH SWITCHES DOWN — the directory card and the public page
-- at `pqp.gg/c/<slug>` — and it deletes nothing. The server, its members and its
-- messages carry on exactly as a private server would; what stops is being
-- findable by strangers and joinable without an invite. An operator never has to
-- reason about which of the two an owner had turned on. That asymmetry is
-- deliberate — pulling a listing is a reversible, low-evidence act an operator
-- should be willing to take within the hour, and deleting a room full of people
-- is not. See docs/CONTENT_SAFETY.md for the runbook and the exact SQL.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS is_community_suspended BOOLEAN NOT NULL DEFAULT FALSE;

-- The member count the directory renders, maintained rather than counted.
--
-- WHY A COLUMN. The directory's default order is "biggest first", so a COUNT(*)
-- over `server_members` per row would run once per card per page — the exact
-- N+1 that makes a listing page slow in a way no index fixes, because the work
-- is proportional to the members of every server shown and not to the page.
-- One integer read off the row the query already has costs nothing.
--
-- IT IS APPROXIMATE AND NOTHING IS AUTHORISED BY IT. Access is always
-- `server_members`; this column decorates a card. A drift shows a wrong number
-- to a browser, never a wrong permission to anyone.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS member_count INTEGER NOT NULL DEFAULT 0;

-- Maintained by a trigger and not by the join/leave paths, because there are
-- six of them and counting: createServer, redeemInvite, joinServerBySso,
-- joinCommunity, leaveServer, the kick/ban route, plus two ON DELETE CASCADEs
-- (a deleted account, a deleted server) that no application code ever sees. A
-- counter kept in application code is a counter that is wrong the first time
-- somebody adds a seventh path — and the cascades mean it would already be
-- wrong today.
--
-- Statement-level would be cheaper under a bulk insert; row-level is used
-- because every real write here is a single membership. A cascading server
-- delete makes this UPDATE match zero rows (the parent is already gone in this
-- transaction), which is correct and silent.
CREATE OR REPLACE FUNCTION pqp_sync_server_member_count() RETURNS TRIGGER AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    UPDATE servers SET member_count = member_count + 1 WHERE id = NEW.server_id;
  ELSIF (TG_OP = 'DELETE') THEN
    -- GREATEST, not a bare subtraction: a count that has somehow drifted low
    -- must not go negative and start rendering "-1 membros" forever.
    UPDATE servers SET member_count = GREATEST(member_count - 1, 0)
    WHERE id = OLD.server_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_server_member_count ON server_members;
CREATE TRIGGER trg_server_member_count
  AFTER INSERT OR DELETE ON server_members
  FOR EACH ROW EXECUTE FUNCTION pqp_sync_server_member_count();

-- Seed the counter for every server that existed before the column did.
--
-- A one-shot, for the reason `data_migrations` exists: the trigger above keeps
-- the number true from the moment it is installed, so this only has to answer
-- for history. Replaying it on every boot would be a full scan of
-- `server_members` at startup forever, to fix a drift the trigger makes
-- impossible.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'server_member_count_backfill_2026_08'
  ) THEN
    UPDATE servers s
    SET member_count = counted.n
    FROM (
      SELECT server_id, COUNT(*)::int AS n FROM server_members GROUP BY server_id
    ) counted
    WHERE counted.server_id = s.id AND s.member_count <> counted.n;

    INSERT INTO data_migrations (name) VALUES ('server_member_count_backfill_2026_08');
  END IF;
END $$;

-- The directory's one index, and it carries the whole default query: filter to
-- listed-and-not-suspended, optionally narrow by category, order by size.
--
-- Partial on the listing predicate because the overwhelming majority of servers
-- on any instance are private and must never be walked. `id` is the tiebreaker
-- so keyset pagination over (member_count, id) is a total order — without it two
-- communities of equal size can swap places between pages and one of them is
-- never shown.
--
-- DROPPED AND REBUILT rather than left to `IF NOT EXISTS`, because the predicate
-- moved from `is_community` to `is_community_listed` when the address and the
-- listing became two switches, and `CREATE INDEX IF NOT EXISTS` on an existing
-- name is a no-op that would leave the old partial set in place — an index that
-- silently stops covering the query it exists for.
DROP INDEX IF EXISTS idx_servers_community_directory;
CREATE INDEX IF NOT EXISTS idx_servers_community_directory
  ON servers (community_category, member_count DESC, id DESC)
  WHERE is_community_listed AND NOT is_community_suspended;

-- Name/tagline search is a plain ILIKE with no index behind it, and that is a
-- considered choice rather than an oversight: it scans only the partial set
-- above (listed communities), which is orders of magnitude smaller than
-- `servers` and is expected to stay in the hundreds while this is flagged off in
-- production. `pg_trgm` is the answer when it stops being — one extension and
-- one GIN index away, with no change to the query shape.

-- Community reports: `subject_type = 'server'`.
--
-- A report about a whole community, filed from the directory by somebody who
-- may never have gone inside. The subject is the LISTING — its name and its
-- stated purpose — which is the one thing a message report cannot reach: the
-- communities that got Orkut's operators criminally charged were rooms whose
-- names were the offence, and most of them never hosted a conversation at all.
--
-- `story` joined the list with stories (see the stories block at the end of
-- this file). Rewritten only when the constraint does not already allow it, so
-- a boot that changes nothing here does not drop and re-validate it, and
-- without the old catch-all handler: a failure here must stop the boot rather
-- than leave the table with no subject CHECK at all.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'reports'::regclass
       AND conname = 'reports_subject_type_check'
       AND pg_get_constraintdef(oid) LIKE '%story%'
  ) THEN
    ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_subject_type_check;
    ALTER TABLE reports
      ADD CONSTRAINT reports_subject_type_check
      CHECK (subject_type IN ('message', 'user', 'server', 'story'));
  END IF;
END $$;

-- The reported community. A SEPARATE COLUMN FROM `server_id`, and the separation
-- is the entire routing decision.
--
-- `server_id` means "file this in that server's own queue", and the table's
-- CHECK ties it to `context_kind = 'server'`. A report ABOUT a community must
-- never land there: it would be readable, and resolvable, by the very owner it
-- accuses. So a community report carries `context_kind = 'none'` and a NULL
-- `server_id` — which is exactly what `idx_reports_instance_status` selects —
-- and names its subject here instead. The owner sees nothing; the instance
-- moderator sees it in the queue they already read.
--
-- SET NULL rather than CASCADE, same reasoning as `reported_message_id`: an
-- owner deleting the community must not delete the open report about it. The
-- name survives in `subject_label`, which is the evidence.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reported_server_id UUID
  REFERENCES servers(id) ON DELETE SET NULL;

DO $$
BEGIN
  ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_server_subject_check;
  ALTER TABLE reports
    ADD CONSTRAINT reports_server_subject_check
    -- One-directional, not an equality: the SET NULL above means a community
    -- report legitimately outlives the community, so
    -- `subject_type = 'server' AND reported_server_id IS NULL` must stay legal.
    CHECK (subject_type = 'server' OR reported_server_id IS NULL);
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- Same duplicate suppression every other subject gets, scoped to open reports
-- so a repeat offence after a resolution is a new row rather than a silent
-- no-op. No COALESCE needed: both columns are NOT NULL for the rows this
-- predicate selects.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open_server_dedupe
  ON reports (reporter_id, reported_server_id)
  WHERE status = 'open' AND subject_type = 'server';
-- ============================================================ character accounts
--
-- The production identity for the house cast: a `users` row that a long-lived
-- bearer token can authenticate as. Webhooks already proved half of this — a
-- real row with a synthetic `clerk_id` that nothing authenticates as — and this
-- table is the other half, and only the other half.
--
-- WHAT IS STORED IS A HASH, NEVER THE TOKEN. `token_hash` is the hex SHA-256 of
-- a 256-bit random secret that exists exactly once, in the provisioning script's
-- output. There is no route, no log line and no column that can hand it back:
-- losing it means minting a new one (`provision.mjs --rotate`), which is the
-- correct trade for a credential that is checked on every request a character
-- makes.
--
-- REVOCATION IS ONE UPDATE. `revoked_at` is checked in the auth lookup, so
-- stopping a character is `UPDATE character_accounts SET revoked_at = NOW()` and
-- takes effect on its next request — without deleting the row, which would take
-- the audit trail of which account the token belonged to with it.
--
-- `label` is the operator's name for the account (the persona id in the ambient
-- runner's YAML). Unique, so provisioning is idempotent: re-running the script
-- finds the existing account instead of minting a second one that would join the
-- server as a duplicate stranger.
CREATE TABLE IF NOT EXISTS character_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  -- Free text: who provisioned this and why. Not a foreign key, because the
  -- operator running a script against DATABASE_URL may not be a `users` row.
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);

-- The auth lookup's only index. Partial on the live rows because a revoked
-- token must never be found by it, and the overwhelming majority of lookups are
-- for live accounts.
CREATE INDEX IF NOT EXISTS idx_character_accounts_live
  ON character_accounts (token_hash)
  WHERE revoked_at IS NULL;

-- Character invariants, repaired on boot under a fingerprint guard.
--
-- Three facts have to be true of every character row, and all three are written
-- at creation by `createCharacterAccount`. They are restated here because the
-- creation path is not the only way a row can reach this table — a hand-run
-- INSERT during an incident, a restored backup taken before a rule existed, or
-- this rule itself changing — and a character that trips the age gate is a
-- socket that closes 4401 with no error anyone will connect to the cause.
--
--   age gate  — a character has no date of birth to declare, so the gate is
--               satisfied at creation. `age_check_dob` stays NULL exactly as it
--               does for a person who passed (see the age-gate block above).
--   dm_privacy — 'nobody'. The hard guardrail is that characters are never in
--               anyone's inbox; this makes the server enforce it with the
--               machinery it already has, rather than trusting the runner to
--               have no code path.
--   onboarding — the wizard's completion flag, so the client never opens a
--               first-run modal at an account with no browser.
--
-- The guard is the same shape as the email scrub and the search-vector
-- migration above: a fingerprint of the rule, stashed in the column comment.
-- Changing any part of the rule string re-arms the pass; leaving it alone makes
-- every subsequent boot a single `col_description` read.
DO $$
DECLARE
  rule CONSTANT TEXT := 'age_checked_at=NOW,age_check_passed=TRUE,dm_privacy=nobody,prefs.onboardedAt';
  marker CONSTANT TEXT := 'pqp-character-invariants ' || md5(rule);
  col_attnum SMALLINT;
  repaired INT := 0;
BEGIN
  SELECT a.attnum INTO col_attnum FROM pg_attribute a
  WHERE a.attrelid = 'users'::regclass AND a.attname = 'is_character'
    AND NOT a.attisdropped;

  IF col_description('users'::regclass, col_attnum) IS NOT DISTINCT FROM marker THEN
    RETURN;
  END IF;

  WITH fixed AS (
    UPDATE users
       SET age_checked_at = COALESCE(age_checked_at, NOW()),
           age_check_passed = TRUE,
           age_check_dob = NULL,
           dm_privacy = 'nobody'
     WHERE is_character
       AND (age_checked_at IS NULL
            OR age_check_passed IS DISTINCT FROM TRUE
            OR dm_privacy <> 'nobody')
    RETURNING id
  )
  SELECT count(*) INTO repaired FROM fixed;

  INSERT INTO user_preferences (user_id, settings)
  SELECT u.id, jsonb_build_object('onboardedAt', to_char(NOW() AT TIME ZONE 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
    FROM users u WHERE u.is_character
  ON CONFLICT (user_id) DO UPDATE
    SET settings = user_preferences.settings
        || jsonb_build_object('onboardedAt',
             COALESCE(user_preferences.settings ->> 'onboardedAt',
               to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));

  IF repaired > 0 THEN
    RAISE NOTICE 'pqp: repaired invariants on % character row(s)', repaired;
  END IF;

  EXECUTE format('COMMENT ON COLUMN users.is_character IS %L', marker);
END $$;

-- ---------------------------------------------------------------------------
-- A server's own two pictures: the icon in the rail, the banner over the
-- channel list.
--
-- FOUR COLUMNS AND NO TABLE, exactly as `users.avatar_url` / `avatar_key` is
-- four-columns-fewer than an `avatars` table would be. An attachment needs a
-- row because it exists in a pending state before any message refers to it and
-- because unclaimed rows must be swept; a server picture's whole lifecycle is
-- "the key of the object we hold, and the URL everything else already reads".
--
-- WHY BOTH A KEY AND A URL, per picture. The URL is what every payload carries
-- and what an `<img src>` is pointed at; the key is what the bucket is asked
-- about. Keeping the key is also the only way to tell "this is the object we
-- stored" from "somebody typed a link", which is what decides whether a
-- replaced object has become an orphan to delete. Same reasoning as avatars.
--
-- Nothing here is NOT NULL: a server without a picture is the overwhelmingly
-- common case and the monogram is a real design, not a placeholder.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS icon_key TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS icon_url TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS banner_key TEXT;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS banner_url TEXT;
-- ============================================================== depoimentos
--
-- Orkut's testimonials, and the one mechanic Brazilians name unprompted when
-- asked what they miss. A friend writes a short thing about you; it is
-- invisible to everyone — including them, after sending — until YOU publish it.
-- `docs/research/communities-orkut.html` §05 is the argument; what follows is
-- the part of it the storage layer has to hold up.
--
-- THE APPROVAL IS THE FEATURE, so `approved_at` is the whole state machine.
-- NULL means pending and readable by the subject alone; non-NULL means the
-- subject chose to display it. There is deliberately no third state and no
-- `status` column: a boolean-plus-timestamp pair invites the classic drift
-- where one says published and the other says nothing.
--
-- REJECTION DELETES THE ROW. No graveyard, no 'declined' state, nothing to
-- mine later. This is not tidiness — it is the direct fix for §02's documented
-- failure, "Não aceita!": because Orkut's unaccepted queue was readable by the
-- recipient FOREVER, Brazilians discovered a depoimento was a private message,
-- and the folklore is what happened when a recipient published one of those by
-- accident. An approval queue that retains what it refuses IS a covert DM
-- channel. The compose flow answers the same problem from the other end by
-- offering a real DM as a first-class second option.
--
-- ONE STANDING DEPOIMENTO PER PAIR — `UNIQUE (author_id, subject_id)`. Writing
-- again REPLACES what is there and returns it to pending, which is also how
-- "editable by the author while pending" is spelled without an edit route.
-- Replacing an already-approved one un-publishes it: the author could have
-- achieved exactly that by withdrawing and rewriting, so refusing here would
-- only add an error message to a sequence that stays possible.
CREATE TABLE IF NOT EXISTS depoimentos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  UNIQUE (author_id, subject_id),
  -- Writing about yourself is not a testimonial. Refused here as well as in
  -- the service so no future path can invent one.
  CHECK (author_id <> subject_id)
);

-- The profile read: approved rows for one subject, newest published first.
-- Partial, because the pending half is never in this order and is never shown
-- to anybody but the subject.
CREATE INDEX IF NOT EXISTS idx_depoimentos_subject_approved
  ON depoimentos (subject_id, approved_at DESC)
  WHERE approved_at IS NOT NULL;

-- The inbox, and the badge that counts it. Also partial: pending rows are the
-- small, hot set, and this index is read on every friends poll.
CREATE INDEX IF NOT EXISTS idx_depoimentos_subject_pending
  ON depoimentos (subject_id, created_at DESC)
  WHERE approved_at IS NULL;

-- The daily write cap counts `author_id` over a time window, and the author's
-- own "what have I written" read uses the same index.
CREATE INDEX IF NOT EXISTS idx_depoimentos_author
  ON depoimentos (author_id, created_at DESC);

-- A BLOCK DESTROYS THE DEPOIMENTO IN BOTH DIRECTIONS, published or not.
--
-- Same placement and the same argument as `friendships_end_on_block()` right
-- above: enforced at the storage layer so it holds for every path that will
-- ever write a block, without each one having to remember this table exists.
-- Deleted rather than hidden, for the reason the whole feature deletes rather
-- than archives — a surviving row is a thing to mine, and after an unblock it
-- would also be a way to prove a block had happened.
CREATE OR REPLACE FUNCTION depoimentos_end_on_block() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM depoimentos
  WHERE (author_id = NEW.user_id AND subject_id = NEW.blocked_user_id)
     OR (author_id = NEW.blocked_user_id AND subject_id = NEW.user_id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_depoimentos_end_on_block ON user_blocks;
CREATE TRIGGER trg_depoimentos_end_on_block
  AFTER INSERT ON user_blocks
  FOR EACH ROW EXECUTE FUNCTION depoimentos_end_on_block();

-- UNFRIENDING WITHDRAWS A PENDING DEPOIMENTO, AND ONLY A PENDING ONE.
--
-- The asymmetry is the point, and it is the answer to the one harassment shape
-- the friends-only gate does not close: a stranger can never write, but an
-- ex-friend can leave something sitting in your queue. Ending the friendship
-- takes it away.
--
-- An APPROVED one survives, because by then it is not theirs. The subject
-- published it, it is on the subject's profile as a thing the subject chose to
-- display, and a falling-out should not silently rewrite somebody's profile.
-- The subject can remove it from the same menu that approved it, whenever they
-- like — which is the version of this where the person the depoimento is about
-- is the one deciding.
CREATE OR REPLACE FUNCTION depoimentos_withdraw_on_unfriend() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM depoimentos
  WHERE approved_at IS NULL
    AND ((author_id = OLD.low_user_id AND subject_id = OLD.high_user_id)
      OR (author_id = OLD.high_user_id AND subject_id = OLD.low_user_id));
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_depoimentos_withdraw_on_unfriend ON friendships;
CREATE TRIGGER trg_depoimentos_withdraw_on_unfriend
  AFTER DELETE ON friendships
  FOR EACH ROW EXECUTE FUNCTION depoimentos_withdraw_on_unfriend();

-- ------------------------------------------- community badges on a profile
--
-- Which of your communities appear as chips on your profile card. TRUE by
-- default, because a listed community is already public — it is in a directory
-- anyone signed in can browse, and the member count on its card already counts
-- you. The badge discloses no new fact; it only makes an existing one legible.
--
-- The opt-out exists anyway, per membership rather than per account, because
-- "public" and "advertised on my profile" are different consents and the
-- interesting cases are always one specific room: a support community, a
-- fandom you are not out about at work, the server for the job you are quietly
-- leaving. One switch for all of them would be no switch at all.
--
-- ONLY LISTED COMMUNITIES ARE EVER CHIPPED — the read path adds
-- `is_community AND NOT is_community_suspended`. A private server is nobody
-- else's business, so this column is inert on the overwhelming majority of
-- rows, and a community the operator has unlisted stops appearing on every
-- profile the moment they pull it, with no per-member fan-out.
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS show_on_profile BOOLEAN NOT NULL DEFAULT TRUE;

-- The profile read: this person's memberships, joined to `servers` and filtered
-- to the listed ones. Partial on the opt-in so an opted-out membership costs
-- nothing to skip, and ordered by `server_id` only as a stable tiebreaker — the
-- real order is by community size, which lives on the joined row.
CREATE INDEX IF NOT EXISTS idx_server_members_profile
  ON server_members (user_id, server_id)
  WHERE show_on_profile;

-- Where THIS member's server rail puts this server (0 is the top). A fact
-- about one account's view, never shared: the member dragged their own rail
-- (`PUT /api/servers/order`). NULL is "never placed": every membership before
-- the feature, and every server joined or created since the last save. The
-- list sorts placed ones first by position, then the NULLs by the server's
-- creation date, which is the order the rail always had, so nobody's rail moves
-- until they drag it, and a new join lands at the bottom beside the "+".
-- Nullable with no default: a catalog-only change, no table rewrite.
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS rail_position INTEGER;
-- Public handles: the `pqp.gg/@rafa` half of an account
-- ---------------------------------------------------------------------------
--
-- WHY THIS IS NOT `username`. `username` is not unique — uniqueness lives on the
-- pair (`username`, `discriminator`), which is what `idx_users_username_discrim`
-- above enforces and what `name#1234` exists to express. A dozen accounts can be
-- `rafa`, so `pqp.gg/rafa` has no answer that does not invent a winner. A handle
-- is therefore a second name that IS unique, claimed first-come, and NULL for
-- almost everybody: nothing in the product requires one, and the only thing it
-- unlocks is a public URL. See packages/shared/src/profiles.ts for the rules.
--
-- The column is nullable and stays nullable. An account with no handle has no
-- public page, which is the correct default for a product whose public surface
-- is deliberately thin.
ALTER TABLE users ADD COLUMN IF NOT EXISTS handle TEXT;

-- When the handle last moved. NULL means "never claimed one", which is the
-- state the 30-day rename cooldown treats as free — see `canRenameHandle`.
-- The cooldown is anti-squatting, not punishment: without it one account can
-- rotate through every desirable name, screenshotting each.
ALTER TABLE users ADD COLUMN IF NOT EXISTS handle_changed_at TIMESTAMPTZ;

-- The format, duplicated from `HANDLE_PATTERN` in @pqp/shared on purpose — same
-- argument as the community-category CHECK above. This is the last line of
-- defence for a value the API is supposed to have validated, and a constraint
-- that only says "some text" defends nothing. `profiles.test.ts` pins the two
-- expressions as equal so a change to one fails the suite rather than the users.
DO $$
BEGIN
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_handle_format;
  ALTER TABLE users
    ADD CONSTRAINT users_handle_format
    CHECK (handle IS NULL OR handle ~ '^[a-z0-9][a-z0-9_.-]{1,18}[a-z0-9]$');
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- THE ARBITER OF "FIRST COME, FIRST SERVED", and the only one.
--
-- Two people typing `neymar` into the claim landing at the same second both see
-- the availability check answer "free" — that check is a read, and a read cannot
-- reserve anything. The application layer's job is to attempt the write and let
-- exactly one of them win; this index is what decides which, and the loser gets
-- a 409 from the 23505 it raises. `claimHandle` in services/profiles.ts is built
-- around that and never tries to pre-check its way out of the race.
--
-- Partial, because NULL is the overwhelmingly common value and a full unique
-- index over a mostly-NULL column is index no query will ever use.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_handle
  ON users (handle)
  WHERE handle IS NOT NULL;

-- ---------------------------------------------------------------------------
-- A person's banner: the strip across the top of `pqp.gg/@rafa`
-- ---------------------------------------------------------------------------
--
-- TWO COLUMNS AND NO TABLE, the third time this product has made that choice
-- and for the third time the same reason: an attachment needs a row because it
-- exists in a pending state before anything refers to it and unclaimed rows
-- must be swept, and a banner's whole lifecycle is "the key of the object we
-- hold, and the URL everything else already reads". `users.avatar_key` /
-- `avatar_url` above is the pattern; `servers.banner_key` / `banner_url` is the
-- other copy.
--
-- WHY IT RIDES THE AVATAR MACHINERY RATHER THAN THE SERVER-IMAGE MACHINERY.
-- The storage key contains the owning ACCOUNT's id, so "is this object mine" is
-- answerable from the string alone and the claim needs no permission check
-- beyond having a session. A server image key names a server that many people
-- are members of, which is why that path is owner-gated at the route. Same
-- bucket, same signer, different authorisation shape — see the file comment on
-- server/src/services/server-images.ts for why the two were never merged.
--
-- Nullable and staying nullable. Almost nobody will upload one, and the profile
-- page draws a gradient generated from the display name's own hue instead — a
-- real design rather than a placeholder, the same deal the avatar monogram gets.
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_key TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_url TEXT;

-- ---------------------------------------------------------------------------
-- Community slugs: the `pqp.gg/c/valorant-brasil` half of a listing
-- ---------------------------------------------------------------------------
--
-- WHY A SECOND IDENTIFIER FOR A ROW THAT ALREADY HAS ONE. `servers.id` is a
-- uuid, which is exactly right for the thing the API talks about and exactly
-- wrong for the thing a person says out loud, prints on a poster, or types from
-- memory. The public page exists so discovery is easy; `/c/3f2a1c9e-…` is not
-- easy. Same argument `users.handle` makes against `users.id`, one level up.
--
-- NULLABLE, and the nullability is load-bearing rather than lazy. A private
-- server has no public address and must not carry one; a community listed
-- before this column existed gets its slug from the one-shot backfill below,
-- and a name that cannot produce a valid slug (pure emoji, two characters) is
-- refused at the route with a field to type one in — never silently given
-- `server-4f2a`, which is a URL nobody would share.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_slug TEXT;

-- The format, duplicated from `COMMUNITY_SLUG_PATTERN` in @pqp/shared on
-- purpose — the third instance of the argument the handle CHECK and the
-- category CHECK both make. `communities.test.ts` pins the two expressions as
-- equal so a change to one fails the suite rather than the users.
DO $$
BEGIN
  ALTER TABLE servers DROP CONSTRAINT IF EXISTS servers_community_slug_format;
  ALTER TABLE servers
    ADD CONSTRAINT servers_community_slug_format
    CHECK (community_slug IS NULL
           OR community_slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$');
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- THE ARBITER OF "FIRST COME, FIRST SERVED" FOR SLUGS, exactly as
-- `idx_users_handle` is for handles: two owners opting in at the same second
-- both see the availability check answer "free", because a read cannot reserve
-- anything. `updateCommunitySettings` attempts the write and converts the 23505
-- into a refusal naming the `slug` field; this index is what decides who won.
--
-- PARTIAL ON `is_community`, which is the ADDRESS switch and not the directory
-- one. That is exactly the right predicate now that the two are separate: the
-- rows that hold a URL are the rows that answer at one, so the constraint reads
-- "no two ADDRESSED communities share an address". A community that leaves the
-- directory keeps both its page and its claim on the name, which is the entire
-- point of splitting the switches; a server that turns the address off keeps the
-- slug on the row for a later change of mind, and stops holding it against a
-- live claimant.
CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_community_slug
  ON servers (community_slug)
  WHERE is_community AND community_slug IS NOT NULL;

-- The public page's read: one listed, unsuspended community by slug. Its own
-- index rather than a share of the directory's, because the directory's leading
-- column is the category and this query has no category to give it.
CREATE INDEX IF NOT EXISTS idx_servers_community_slug_public
  ON servers (community_slug)
  WHERE is_community AND NOT is_community_suspended;

-- ONE-SHOT BACKFILL for communities listed before slugs existed.
--
-- Runs on every boot and is a no-op after the first, because it only touches
-- rows whose slug is still NULL. The derivation is the SQL twin of
-- `slugifyCommunityName`: lowercase, strip accents through `unaccent`-free
-- ASCII folding (`translate` over the vowels a Brazilian keyboard actually
-- produces, which is what `normalize('NFD')` buys the TypeScript version),
-- collapse everything else to single hyphens, trim the ends, cap at forty.
--
-- COLLISIONS ARE LEFT UNRESOLVED ON PURPOSE, and this is the interesting part.
-- The window function picks one winner per derived slug — oldest listing first,
-- which is the same "first come" rule the live path enforces — and every loser
-- keeps a NULL slug. A loser is then a listed community with no public page,
-- which the directory renders exactly as it renders a community listed before
-- this change: everything works, the share button is simply absent, and its
-- owner picks an address in settings whenever they get round to it. The
-- alternative — appending `-2` — mints URLs nobody chose, nobody would share,
-- and nobody can tell apart.
--
-- Anything that fails the CHECK (a name that folds to nothing, or to two
-- characters) is filtered out by the length test rather than written and
-- rejected, so this block can never abort a boot.
DO $$
DECLARE
  filled INTEGER;
BEGIN
  WITH derived AS (
    SELECT
      s.id,
      s.created_at,
      NULLIF(
        LEFT(
          TRIM(BOTH '-' FROM
            REGEXP_REPLACE(
              TRANSLATE(
                LOWER(s.name),
                'áàâãäéèêëíìîïóòôõöúùûüçñ',
                'aaaaaeeeeiiiiooooouuuucn'
              ),
              '[^a-z0-9]+', '-', 'g'
            )
          ),
          40
        ),
        ''
      ) AS slug
    FROM servers s
    WHERE s.is_community AND s.community_slug IS NULL
  ),
  ranked AS (
    SELECT id, TRIM(BOTH '-' FROM slug) AS slug,
           ROW_NUMBER() OVER (
             PARTITION BY TRIM(BOTH '-' FROM slug)
             ORDER BY created_at ASC, id ASC
           ) AS rank
    FROM derived
    WHERE slug IS NOT NULL
  )
  UPDATE servers s
     SET community_slug = r.slug
    FROM ranked r
   WHERE s.id = r.id
     AND r.rank = 1
     AND LENGTH(r.slug) BETWEEN 3 AND 40
     AND r.slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'
     -- Reserved words are refused here too, so the backfill cannot hand out an
     -- address the live claim path would never allow. Kept short deliberately:
     -- this list only has to agree with RESERVED_COMMUNITY_SLUGS on the words
     -- a real community name could plausibly fold to.
     AND r.slug NOT IN ('new', 'nova', 'novo', 'all', 'todas', 'todos',
                        'search', 'busca', 'explore', 'explorar', 'admin',
                        'staff', 'equipe', 'moderacao', 'suporte', 'support',
                        'oficial', 'official', 'pqp', 'api', 'app', 'www',
                        'null', 'undefined', 'config')
     -- The unique index is the real arbiter; this only keeps the statement from
     -- colliding with a slug some other boot (or a live claim) already wrote.
     AND NOT EXISTS (
       SELECT 1 FROM servers other
        WHERE other.community_slug = r.slug
          AND other.is_community
          AND other.id <> s.id
     );

  GET DIAGNOSTICS filled = ROW_COUNT;
  IF filled > 0 THEN
    RAISE NOTICE 'pqp: derived community slugs for % listing(s)', filled;
  END IF;
END $$;

-- --------------------------------------------------------------- feedback
--
-- Product feedback from the box in settings — a different thing from
-- `reports`, which are about people and route to moderators. Feedback is
-- about the product and is read only by the operator (the same
-- INSTANCE_MODERATOR_CLERK_IDS gate the instance report queue uses).
--
-- `status` has one fun value: 'confirmed' marks a bug report as a real
-- catch, and confirming it is what grants the reporter the caça-bugs badge
-- in `user_badges`. BIGSERIAL id so the queue keysets the same way reports
-- do. The author is SET NULL, not CASCADE: feedback about a bug outlives
-- the account that filed it.
CREATE TABLE IF NOT EXISTS feedback (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'idea', 'other')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'confirmed', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_feedback_status_id
  ON feedback (status, id DESC);

-- Where the person was when they wrote it: platform, build, route, call
-- state, Faro session (`feedbackContextSchema` in @pqp/shared), plus the user
-- agent the server read from its own request header. NULL for anything filed
-- before this column, and for clients that send none. Read by the operator
-- dashboard only.
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS context JSONB;

-- The dashboard counts each author's items per row it shows, and an account
-- deletion nulls this column; both want it indexed.
CREATE INDEX IF NOT EXISTS idx_feedback_user ON feedback (user_id);

-- Earned marks, keyed by a stable badge slug ('caca-bugs', 'turma-1000').
-- Deliberately generic — the next achievement is one INSERT away — and
-- deliberately NOT the community-membership "badges" on the public profile,
-- which are derived from server_members at read time and mean membership,
-- not merit.
--
-- `ordinal` is the signup-order number for numbered badges (Turma dos 1000).
-- Null on unnumbered marks. The unique pair forbids two people sharing #47.
-- Deleting an account cascades the row and leaves a gap; numbers are not
-- recycled (the stamp is one-shot: if any turma-1000 row exists, it stops).
CREATE TABLE IF NOT EXISTS user_badges (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, badge)
);

ALTER TABLE user_badges ADD COLUMN IF NOT EXISTS ordinal INTEGER;
ALTER TABLE user_badges DROP CONSTRAINT IF EXISTS user_badges_ordinal_positive;
ALTER TABLE user_badges ADD CONSTRAINT user_badges_ordinal_positive
  CHECK (ordinal IS NULL OR ordinal >= 1);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_badges_badge_ordinal
  ON user_badges (badge, ordinal)
  WHERE ordinal IS NOT NULL;

-- ------------------------------------------------------ call ratings
--
-- One prompted score per call, asked once when a call ends. Distinct from
-- `feedback` on purpose: feedback is volunteered, which selects for people
-- already annoyed enough to open settings, while this is asked, and is the
-- only signal here a quiet majority ever produces. Averaging the two together
-- would make both meaningless.
--
-- What is NOT here is the point: no peer ids, no message content, no channel
-- name, no address. A row is a score, the shape of the call it scored, and a
-- time. `user_id` goes NULL rather than cascading away, because a rating from
-- somebody who later deleted their account is still a true thing about how the
-- product performed that day.
CREATE TABLE IF NOT EXISTS call_ratings (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  channel_id UUID REFERENCES channels(id) ON DELETE SET NULL,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  -- Only ever written on a low score, where the number does not say what broke.
  note TEXT,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds >= 0),
  peer_count SMALLINT NOT NULL CHECK (peer_count >= 0),
  transport TEXT NOT NULL CHECK (transport IN ('mesh', 'livekit')),
  had_screen_share BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- What the media actually did during the call: frame rate and frame height
-- (median + p10) for the local outbound screen share and the inbound screen
-- share watched the most, freeze/drop counts, qualityLimitationReason
-- seconds, packet loss, RTT and whether the path was relayed. Validated by
-- `mediaQualitySchema` in @pqp/shared before it ever reaches this insert --
-- bounded numbers and one boolean, never a peer id or an address. Nullable
-- because most rows predate this column and a call with nothing to sample
-- (audio-only, or a build that has not shipped the sampler) still rates.
ALTER TABLE call_ratings ADD COLUMN IF NOT EXISTS media_quality JSONB;

-- The dashboard reads "everything since <time>", grouped. Nothing reads a
-- single row by id, so the index follows the only query that exists.
CREATE INDEX IF NOT EXISTS idx_call_ratings_created_at
  ON call_ratings (created_at DESC);

-- ------------------------------------------------------ acquisition
--
-- Where an account came from, as the landing page saw it: the `utm_source`,
-- `utm_medium`, `utm_campaign`, `gclid` and `ref` parameters on the URL the
-- person first arrived with, plus the path they landed on. This exists so a
-- paid or organic channel can be judged by signups rather than by clicks,
-- WITHOUT a cookie, a pixel or any third-party tag on the site: the client
-- remembers the parameters in its own localStorage through the sign-up, sends
-- them once, and deletes them.
--
-- FIRST TOUCH, AND NEVER OVERWRITTEN. The write in services/acquisition.ts is
-- `WHERE acquisition_at IS NULL` and is refused outright for an account older
-- than a day, so a later campaign click by somebody who already has an account
-- is a visit, not an acquisition. Nothing here is ever read back into a user
-- payload; the only reader is the operator's GET /api/admin/acquisition, which
-- groups counts by source/medium/campaign. The columns are deliberately absent
-- from DB_USER_COLUMNS for that reason. Every value is bounded at the API
-- (acquisitionSchema) because a query string is user-writable.
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_source TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_medium TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_campaign TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_gclid TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_ref TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_landing TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_at TIMESTAMPTZ;
-- Seconds between the sign-up modal opening and the account being ready, as
-- the person's own browser clocked it (rounded to 5 s, capped at an hour;
-- absent when the two ends were not in the same visit). `created_at` starts
-- after Clerk finishes, so without this the heaviest step of the funnel is
-- unmeasured. A duration, never a timestamp: it identifies nobody and is read
-- only as percentiles by GET /api/admin/acquisition.
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_signup_s INTEGER;
-- The account was created from the public Jam site (jam.pqp.gg): the first-touch acquisition
-- said `site: "jam"` (every link the site hands over carries `site=jam`). The one durable
-- marker for it (acquisition_ref is a free label: a clip's `ref=clip-ana` is a jam door too).
-- Written once, by the same guarded UPDATE as the rest of the first touch; read only as a
-- boolean on GET /api/jam-public/config (`siteOrigin`, behind the runtime flag `jam_site_inbox`),
-- where it keeps the chat app's first-run surfaces off a person who came to jam. A timestamp
-- and no default, so adding it rewrites nothing.
ALTER TABLE users ADD COLUMN IF NOT EXISTS jam_site_origin_at TIMESTAMPTZ;
-- The generation of the Jam site's read-only inbox token (`jam_site_inbox`,
-- services/jam-site-token.ts). A token carries the generation it was minted at and the inbox
-- read answers only while it still equals this column, so bumping it revokes every token of
-- the account at once: sign-out (from the app or from the site), an operator's block of the
-- publisher, and the start of an account deletion all do. Read together with
-- `deletion_started_at` and `jam_public_blocks`, so a missed bump is still a refusal.
ALTER TABLE users ADD COLUMN IF NOT EXISTS jam_site_token_epoch INTEGER NOT NULL DEFAULT 0;

-- --------------------------------------------------------------- connections
--
-- Linked Steam / Battle.net / Twitch accounts. Not a login: Clerk stays the
-- identity, these rows are proven badges. Disconnecting one does not sign
-- anyone out.
--
-- WHAT IS STORED. The stable id the provider returned (SteamID64, Battle.net
-- numeric id, Twitch user id), a display name and optional avatar/profile URL
-- snapshotted at link time, and a visibility. Access tokens are deliberately
-- absent — we only needed them to learn who the person is, and keeping one
-- would be a credential vault for a feature that does not call those APIs
-- again. Refresh is "connect again".
--
-- UNIQUENESS. One row per (user, provider): a pqp account has at most one
-- Steam. One row per (provider, provider_user_id): a Steam account belongs
-- to at most one pqp user. The second index is what stops two people claiming
-- the same BattleTag by racing the first.
--
-- ON DELETE CASCADE with the user row, so account deletion (LGPD art. 18)
-- takes the links with it. The OAuth-state table below is the same.
--
-- `visibility`: hidden (settings only) / shared (in-app profile card) /
-- public (also pqp.gg/@handle). Default shared — putting a Steam URL on a
-- page served to the open internet is an extra, explicit tap.

CREATE TABLE IF NOT EXISTS user_connections (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL
    CHECK (provider IN ('steam', 'battlenet', 'twitch')),
  provider_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  profile_url TEXT,
  visibility TEXT NOT NULL DEFAULT 'shared'
    CHECK (visibility IN ('hidden', 'shared', 'public')),
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, provider)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_connections_provider_subject
  ON user_connections (provider, provider_user_id);

-- One-time OAuth / OpenID state. The nonce is the CSRF token in `state`
-- (and in Steam's return_to). Consumed on complete, swept after 10 minutes
-- if the person never came back. `pkce_verifier` is Twitch-only; Steam and
-- Battle.net leave it NULL.

CREATE TABLE IF NOT EXISTS connection_oauth_states (
  nonce TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL
    CHECK (provider IN ('steam', 'battlenet', 'twitch')),
  redirect_origin TEXT NOT NULL,
  pkce_verifier TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_connection_oauth_states_created
  ON connection_oauth_states (created_at);

-- --------------------------------------------------------------- permissions
--
-- Discord's published 8-step overwrite algorithm
-- (https://docs.discord.com/developers/topics/permissions), stored as BIGINT
-- bitfields. Wire format is a decimal string; JS math is always bigint.
--
-- Bits 0–22, matching packages/shared/src/permissions.ts:
--   0 CREATE_INVITE          1
--   1 KICK_MEMBERS           2
--   2 BAN_MEMBERS            4
--   3 ADMINISTRATOR          8
--   4 MANAGE_CHANNELS        16
--   5 MANAGE_SERVER          32
--   6 VIEW_CHANNEL           64
--   7 SEND_MESSAGES          128
--   8 MANAGE_MESSAGES        256
--   9 ATTACH_FILES           512
--  10 READ_MESSAGE_HISTORY   1024
--  11 MENTION_EVERYONE       2048
--  12 CONNECT                4096
--  13 SPEAK                  8192
--  14 MUTE_MEMBERS           16384
--  15 CHANGE_NICKNAME        32768
--  16 MANAGE_NICKNAMES       65536
--  17 MANAGE_ROLES           131072
--  18 MODERATE_MEMBERS       262144
--  19 ADD_REACTIONS          524288
--  20 MANAGE_WEBHOOKS        1048576
--  21 STREAM                 2097152
--  22 MOVE_MEMBERS           4194304
--
-- ALL = 8388607. Default @everyone = 2668225.
--
-- Seeded roles per server: `@everyone` (implicit, never a member_roles row),
-- Moderator, Manager, Admin (ADMINISTRATOR), and Owner (display only;
-- servers.owner_id is still the source of ownership and short-circuits to ALL).

ALTER TABLE servers ADD COLUMN IF NOT EXISTS permissions_version INTEGER NOT NULL DEFAULT 0;

ALTER TABLE server_members ADD COLUMN IF NOT EXISTS nickname TEXT;

-- The `?ref=` tag the invite link carried when this membership was made
-- (`convite`, `discord`, ...), normalised by `normalizeJoinRef` in
-- @pqp/shared. NULL for every other door in (owner, SSO, directory, a code
-- typed by hand, a link without a tag). A channel tag and nothing else: no
-- identifier, never shown to anybody, read only as a COUNT by
-- `GET /api/admin/metrics` (`imports`, `product.invites.joinsByRef7d`).
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS join_ref TEXT;
-- The metrics read "tagged joins in the last 7 days" every 30 seconds. Partial,
-- so it holds only tagged rows and never the membership history before them.
CREATE INDEX IF NOT EXISTS idx_server_members_join_ref
  ON server_members (joined_at) WHERE join_ref IS NOT NULL;

-- Which DOOR this membership came through, as a fixed small set rather than a
-- free-text tag: `join_ref` above answers "which invite link" and stays NULL
-- for every door that is not an invite, which is exactly the gap that left
-- every join at the 2026-09-26 moonkisticos watch party unattributed: 100
-- people came in through `/c/<slug>` and the directory and neither door wrote
-- anything. This column is the other half: it names the DOOR (invite / SSO /
-- community address / community directory / the QG corner-card hint / the
-- first-run default placement), independent of whether that door also
-- carried a finer tag.
--
-- Written by the same call that creates the row, never backfilled and never
-- corrected after: `joinCommunity` (services/communities.ts), `redeemInvite`
-- (services/invites.ts, alongside join_ref) and `joinServerBySso`
-- (services/servers.ts) each stamp it once, inside the same transaction as
-- the INSERT. NULL means the server's owner (server creation is not a "join"),
-- a dev-seed or character-account row, or a membership made before this
-- column existed, never a door this column forgot to name.
--
-- Like join_ref: no identifier, never shown to anybody in a user-facing
-- payload, read only as a COUNT (`GET /api/admin/metrics`,
-- `product.serverJoins.bySource7d`, and the per-server query in
-- tools/admin-dashboard/README.md).
ALTER TABLE server_members ADD COLUMN IF NOT EXISTS join_source TEXT
  CHECK (join_source IN (
    'invite', 'sso', 'community_address', 'community_directory', 'qg_hint',
    'default_placement'
  ));
-- Per-server "joins by source" is the query this exists to make cheap: the
-- documented query in tools/admin-dashboard/README.md filters on server_id
-- first, so that is the leading column.
CREATE INDEX IF NOT EXISTS idx_server_members_join_source
  ON server_members (server_id, joined_at) WHERE join_source IS NOT NULL;
-- The instance-wide 7-day aggregate metrics.ts reads for
-- `product.serverJoins.bySource7d` has no server_id predicate, so the index
-- above (server_id-leading) cannot narrow it by joined_at: same shape as
-- idx_server_members_join_ref just above, joined_at-leading and nothing else.
CREATE INDEX IF NOT EXISTS idx_server_members_join_source_joined_at
  ON server_members (joined_at) WHERE join_source IS NOT NULL;

-- Servers that began as a Discord Guild Template copy. The audit row is the
-- only record of that, and the operator dashboard counts it every 30 seconds,
-- so it gets a partial index rather than a scan of the whole log.
CREATE INDEX IF NOT EXISTS idx_audit_log_discord_import
  ON audit_log (created_at) WHERE action = 'server.discord_import';
-- The same rows by server, for the owner's "did people come over" strip
-- (`getDiscordImportArrivals`). It runs for every manager of every server
-- once `discord_bring_crew` is on, and almost none were imported: without
-- this the only way in is `idx_audit_log_server_id`, which walks every audit
-- row of the server (up to the retention window) to find nothing. Imports are
-- a handful a day, so this stays tiny.
CREATE INDEX IF NOT EXISTS idx_audit_log_discord_import_server
  ON audit_log (server_id, id) WHERE action = 'server.discord_import';

ALTER TABLE messages ADD COLUMN IF NOT EXISTS mention_everyone BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS mention_here BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT,
  hoist BOOLEAN NOT NULL DEFAULT FALSE,
  mentionable BOOLEAN NOT NULL DEFAULT FALSE,
  permissions BIGINT NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  is_everyone BOOLEAN NOT NULL DEFAULT FALSE,
  system_key TEXT CHECK (system_key IN ('everyone', 'owner', 'admin', 'manager', 'moderator', 'vip')),
  show_badge BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_everyone
  ON roles (server_id) WHERE is_everyone;

CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_system_key
  ON roles (server_id, system_key) WHERE system_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_name_ci
  ON roles (server_id, LOWER(name));

CREATE INDEX IF NOT EXISTS idx_roles_server_position
  ON roles (server_id, position);

CREATE TABLE IF NOT EXISTS member_roles (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (server_id, user_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_member_roles_user_server
  ON member_roles (user_id, server_id);

-- Role grants are membership. Kick, ban, and leave delete server_members;
-- without this FK those rows survived, so a rejoining moderator kept KICK /
-- BAN / MANAGE_ROLES. Sweep orphans first so the constraint can land on a
-- database that already ran the table create without it.
DELETE FROM member_roles mr
 WHERE NOT EXISTS (
   SELECT 1 FROM server_members sm
    WHERE sm.server_id = mr.server_id AND sm.user_id = mr.user_id
 );

DO $$
BEGIN
  ALTER TABLE member_roles DROP CONSTRAINT IF EXISTS member_roles_membership_fk;
  ALTER TABLE member_roles
    ADD CONSTRAINT member_roles_membership_fk
    FOREIGN KEY (server_id, user_id)
    REFERENCES server_members (server_id, user_id)
    ON DELETE CASCADE;
EXCEPTION
  WHEN others THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS channel_overwrites (
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('role', 'member')),
  target_id UUID NOT NULL,
  allow BIGINT NOT NULL DEFAULT 0,
  deny BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, target_type, target_id)
);

-- `@everyone` is implicit membership. A row here would OR its bits twice.
CREATE OR REPLACE FUNCTION reject_everyone_member_role()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM roles r
     WHERE r.id = NEW.role_id
       AND (r.is_everyone OR r.system_key IN ('everyone', 'owner'))
  ) THEN
    RAISE EXCEPTION 'cannot assign the @everyone or Owner role';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS member_roles_reject_everyone ON member_roles;
CREATE TRIGGER member_roles_reject_everyone
  BEFORE INSERT OR UPDATE ON member_roles
  FOR EACH ROW
  EXECUTE FUNCTION reject_everyone_member_role();

-- Keep the seeded Admin role in sync with the derived rank column, so a raw
-- INSERT of role='admin' (tests, older paths) still receives ADMINISTRATOR.
CREATE OR REPLACE FUNCTION sync_admin_member_role()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_admin_id UUID;
BEGIN
  -- Rank refresh writes the compatibility column from cargos. Skip so that
  -- assigning Manager does not also grant the Admin cargo.
  IF current_setting('pqp.skip_rank_sync', true) = 'on' THEN
    RETURN NEW;
  END IF;
  SELECT id INTO v_admin_id
    FROM roles
   WHERE server_id = NEW.server_id AND system_key = 'admin';
  IF v_admin_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.role = 'admin' THEN
    INSERT INTO member_roles (server_id, user_id, role_id)
    VALUES (NEW.server_id, NEW.user_id, v_admin_id)
    ON CONFLICT DO NOTHING;
  ELSIF NEW.role = 'member' THEN
    DELETE FROM member_roles
     WHERE server_id = NEW.server_id
       AND user_id = NEW.user_id
       AND role_id = v_admin_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS server_members_sync_admin_role ON server_members;
CREATE TRIGGER server_members_sync_admin_role
  AFTER INSERT OR UPDATE OF role ON server_members
  FOR EACH ROW
  EXECUTE FUNCTION sync_admin_member_role();

-- Seed @everyone + Admin on every existing server, then write private-channel
-- overwrites so channel_viewable can replace the old is_private OR rank hatch.
-- Must run BEFORE the function is first used on this boot.
DO $$
DECLARE
  filled INTEGER;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'permissions_roles_backfill_2026_08'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO roles (server_id, name, permissions, position, is_everyone, system_key, mentionable)
  SELECT s.id, 'everyone', 2668225, 0, TRUE, 'everyone', FALSE
    FROM servers s
   WHERE NOT EXISTS (
     SELECT 1 FROM roles r WHERE r.server_id = s.id AND r.is_everyone
   );

  INSERT INTO roles (server_id, name, permissions, position, is_everyone, system_key, mentionable)
  SELECT s.id, 'Admin', 8388607, 1, FALSE, 'admin', FALSE
    FROM servers s
   WHERE NOT EXISTS (
     SELECT 1 FROM roles r WHERE r.server_id = s.id AND r.system_key = 'admin'
   );

  INSERT INTO member_roles (server_id, user_id, role_id)
  SELECT sm.server_id, sm.user_id, r.id
    FROM server_members sm
    JOIN roles r ON r.server_id = sm.server_id AND r.system_key = 'admin'
   WHERE sm.role = 'admin'
  ON CONFLICT DO NOTHING;

  -- Private channels: @everyone deny VIEW (64), listed members allow VIEW.
  INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
  SELECT c.id, 'role', r.id, 0, 64
    FROM channels c
    JOIN roles r ON r.server_id = c.server_id AND r.is_everyone
   WHERE c.kind = 'server' AND c.is_private
  ON CONFLICT DO NOTHING;

  INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
  SELECT cm.channel_id, 'member', cm.user_id, 64, 0
    FROM channel_members cm
    JOIN channels c ON c.id = cm.channel_id
   WHERE c.kind = 'server' AND c.is_private
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS filled = ROW_COUNT;
  INSERT INTO data_migrations (name) VALUES ('permissions_roles_backfill_2026_08');
  RAISE NOTICE 'pqp: seeded roles/overwrites (last insert % rows)', filled;
END $$;

-- @everyone must not carry kick/ban/timeout/Administrator (bits 1, 2, 3, 18).
UPDATE roles
   SET permissions = permissions & ~262158
 WHERE is_everyone
   AND (permissions & 262158) <> 0;

-- Seeded Admin is hoisted so the member list matches the old Owner/Admins
-- headings without hardcoding rank names.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'admin_role_hoist_2026_08'
  ) THEN
    RETURN;
  END IF;
  UPDATE roles SET hoist = TRUE WHERE system_key = 'admin' AND NOT hoist;
  INSERT INTO data_migrations (name) VALUES ('admin_role_hoist_2026_08');
END $$;

-- Existing databases still have the old CHECK. Drop every system_key check
-- (the inline name is usually roles_system_key_check, but do not depend on it).
-- Widen it, then add Owner / Manager / Moderator / VIP without colliding with
-- homemade names, and park custom cargos *below* staff so a homemade cargo
-- does not outrank Admin.
DO $$
DECLARE
  cname TEXT;
BEGIN
  FOR cname IN
    SELECT con.conname
      FROM pg_constraint con
     WHERE con.conrelid = 'roles'::regclass
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%system_key%'
  LOOP
    EXECUTE format('ALTER TABLE roles DROP CONSTRAINT %I', cname);
  END LOOP;
END $$;
ALTER TABLE roles ADD CONSTRAINT roles_system_key_check
  CHECK (system_key IS NULL OR system_key IN ('everyone', 'owner', 'admin', 'manager', 'moderator', 'vip'));

ALTER TABLE roles ADD COLUMN IF NOT EXISTS show_badge BOOLEAN NOT NULL DEFAULT TRUE;

CREATE OR REPLACE FUNCTION pqp_unique_role_name(p_server_id UUID, p_wanted TEXT)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  candidate TEXT := p_wanted;
  n INTEGER := 2;
  stem TEXT := left(p_wanted, 28);
BEGIN
  WHILE EXISTS (
    SELECT 1 FROM roles
     WHERE server_id = p_server_id AND LOWER(name) = LOWER(candidate)
  ) LOOP
    candidate := stem || '_' || n::text;
    n := n + 1;
  END LOOP;
  RETURN candidate;
END;
$$;

-- Moderator extras: KICK(2) | MANAGE_MESSAGES(256) | MUTE(16384) |
-- MANAGE_NICKNAMES(65536) | MODERATE_MEMBERS(262144) | MOVE(4194304) |
-- START_WATCH_PARTY(8388608) = 12927234.
-- Manager: ALL(536870911) minus ADMINISTRATOR(8) and MANAGE_EMOJI(268435456)
-- = 268435447.
-- POST_STORIES is bit 25, USE_SOUNDBOARD bit 26 and MANAGE_SOUNDBOARD bit
-- 27. The number below is only for a hall that still has no manager row.
-- Existing rows gain the soundboard bits in soundboard_bits_2026_10b.
-- VIP is a colour and a hoist with no extra bits (0).
-- Insert colours match STAFF_ROLE_COLORS in packages/shared/src/permissions.ts.
CREATE OR REPLACE FUNCTION pqp_ensure_staff_ladder(p_server_id UUID)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_pos INTEGER;
  r RECORD;
BEGIN
  -- Claim a homemade cargo named VIP so existing halls keep their grants
  -- and colour instead of growing a second row called VIP_2.
  UPDATE roles
     SET system_key = 'vip',
         hoist = TRUE,
         show_badge = TRUE
   WHERE server_id = p_server_id
     AND system_key IS NULL
     AND LOWER(name) = 'vip'
     AND NOT EXISTS (
       SELECT 1 FROM roles x
        WHERE x.server_id = p_server_id AND x.system_key = 'vip'
     );

  IF NOT EXISTS (
    SELECT 1 FROM roles WHERE server_id = p_server_id AND system_key = 'vip'
  ) THEN
    INSERT INTO roles (
      server_id, name, permissions, position, is_everyone, system_key,
      mentionable, hoist, show_badge, color
    )
    VALUES (
      p_server_id, pqp_unique_role_name(p_server_id, 'VIP'), 0, 1,
      FALSE, 'vip', FALSE, TRUE, TRUE, '#B794D4'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM roles WHERE server_id = p_server_id AND system_key = 'moderator'
  ) THEN
    INSERT INTO roles (
      server_id, name, permissions, position, is_everyone, system_key,
      mentionable, hoist, show_badge, color
    )
    VALUES (
      p_server_id, pqp_unique_role_name(p_server_id, 'Moderator'), 12927234, 1,
      FALSE, 'moderator', FALSE, TRUE, TRUE, '#4EC4B0'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM roles WHERE server_id = p_server_id AND system_key = 'manager'
  ) THEN
    INSERT INTO roles (
      server_id, name, permissions, position, is_everyone, system_key,
      mentionable, hoist, show_badge, color
    )
    VALUES (
      p_server_id, pqp_unique_role_name(p_server_id, 'Manager'), 268435447, 2,
      FALSE, 'manager', FALSE, TRUE, TRUE, '#6BA3E8'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM roles WHERE server_id = p_server_id AND system_key = 'owner'
  ) THEN
    INSERT INTO roles (
      server_id, name, permissions, position, is_everyone, system_key,
      mentionable, hoist, show_badge, color
    )
    VALUES (
      p_server_id, pqp_unique_role_name(p_server_id, 'Owner'), 0, 4,
      FALSE, 'owner', FALSE, TRUE, TRUE, '#E0B84C'
    );
  END IF;

  UPDATE roles SET hoist = TRUE
   WHERE server_id = p_server_id
     AND system_key IN ('vip', 'admin', 'manager', 'moderator', 'owner')
     AND NOT hoist;

  UPDATE roles SET color = '#B794D4'
   WHERE server_id = p_server_id AND system_key = 'vip' AND color IS NULL;

  UPDATE roles SET position = 0
   WHERE server_id = p_server_id AND is_everyone;

  v_pos := 1;
  FOR r IN
    SELECT id FROM roles
     WHERE server_id = p_server_id AND system_key IS NULL
     ORDER BY position ASC, LOWER(name) ASC, id ASC
  LOOP
    UPDATE roles SET position = v_pos WHERE id = r.id;
    v_pos := v_pos + 1;
  END LOOP;

  UPDATE roles SET position = v_pos
   WHERE server_id = p_server_id AND system_key = 'vip';
  v_pos := v_pos + 1;
  UPDATE roles SET position = v_pos
   WHERE server_id = p_server_id AND system_key = 'moderator';
  v_pos := v_pos + 1;
  UPDATE roles SET position = v_pos
   WHERE server_id = p_server_id AND system_key = 'manager';
  v_pos := v_pos + 1;
  UPDATE roles SET position = v_pos
   WHERE server_id = p_server_id AND system_key = 'admin';
  v_pos := v_pos + 1;
  UPDATE roles SET position = v_pos
   WHERE server_id = p_server_id AND system_key = 'owner';
END;
$$;

DO $$
DECLARE
  s RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'staff_ladder_2026_08'
  ) THEN
    RETURN;
  END IF;

  FOR s IN SELECT id FROM servers LOOP
    PERFORM pqp_ensure_staff_ladder(s.id);
  END LOOP;

  INSERT INTO data_migrations (name) VALUES ('staff_ladder_2026_08');
END $$;

-- Paint seeded staff cargos that still have no colour. Do not overwrite a
-- colour someone already set, and do not re-run pqp_ensure_staff_ladder
-- (that would re-park custom cargos below staff). Hexes match STAFF_ROLE_COLORS.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'staff_colors_2026_08'
  ) THEN
    RETURN;
  END IF;
  UPDATE roles SET color = '#E0B84C' WHERE system_key = 'owner' AND color IS NULL;
  UPDATE roles SET color = '#D46A8A' WHERE system_key = 'admin' AND color IS NULL;
  UPDATE roles SET color = '#6BA3E8' WHERE system_key = 'manager' AND color IS NULL;
  UPDATE roles SET color = '#4EC4B0' WHERE system_key = 'moderator' AND color IS NULL;
  INSERT INTO data_migrations (name) VALUES ('staff_colors_2026_08');
END $$;

-- Seed VIP on halls that already ran staff_ladder_2026_08. Claims a homemade
-- cargo named VIP (keeps grants and colour) instead of inserting VIP_2.
DO $$
DECLARE
  s RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'staff_vip_2026_08'
  ) THEN
    RETURN;
  END IF;

  FOR s IN SELECT id FROM servers LOOP
    PERFORM pqp_ensure_staff_ladder(s.id);
  END LOOP;

  INSERT INTO data_migrations (name) VALUES ('staff_vip_2026_08');
END $$;

-- MANAGE_WEBHOOKS (bit 20 = 1048576). Owner/Administrator already resolve to
-- PERMISSION_ALL in application code, but stored system-role masks must carry
-- the new bit so a manager who is not the owner person still passes
-- requirePermission. The fingerprint is the same shape as the email-scrub
-- and character-invariants repairs: changing the rule re-arms the pass.
DO $$
DECLARE
  rule CONSTANT TEXT := 'OR MANAGE_WEBHOOKS(1048576) onto manager/admin/owner';
  marker CONSTANT TEXT := 'pqp-manage-webhooks-bit ' || md5(rule);
  col_attnum SMALLINT;
BEGIN
  SELECT a.attnum INTO col_attnum FROM pg_attribute a
  WHERE a.attrelid = 'roles'::regclass AND a.attname = 'permissions'
    AND NOT a.attisdropped;

  IF col_description('roles'::regclass, col_attnum) IS NOT DISTINCT FROM marker THEN
    RETURN;
  END IF;

  UPDATE roles
     SET permissions = permissions | 1048576
   WHERE system_key IN ('manager', 'admin', 'owner');

  EXECUTE format(
    'COMMENT ON COLUMN roles.permissions IS %L',
    marker
  );
END $$;

-- STREAM (bit 21 = 2097152) and MOVE_MEMBERS (bit 22 = 4194304).
-- Stream rides with Speak so an existing listen-only overwrite stays silent
-- on camera and screen too. Move rides with timeout, which is what move and
-- disconnect used before they had their own bit.
--
-- One-shot via data_migrations, not a comment on roles.permissions. That
-- column's comment is already the MANAGE_WEBHOOKS fingerprint; sharing it
-- made this block and that one re-run on every boot, which OR'd STREAM back
-- onto any role an owner had split to mic-only.
DO $$
DECLARE
  speak CONSTANT BIGINT := 8192;
  stream CONSTANT BIGINT := 2097152;
  moderate CONSTANT BIGINT := 262144;
  move CONSTANT BIGINT := 4194304;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'stream_move_bits_2026_09'
  ) THEN
    RETURN;
  END IF;

  UPDATE roles
     SET permissions = permissions | stream
   WHERE (permissions & speak) = speak;

  UPDATE channel_overwrites
     SET allow = allow | CASE WHEN (allow & speak) = speak THEN stream ELSE 0 END,
         deny = deny | CASE WHEN (deny & speak) = speak THEN stream ELSE 0 END;

  UPDATE roles
     SET permissions = permissions | move
   WHERE (permissions & moderate) = moderate;

  UPDATE servers
     SET permissions_version = permissions_version + 1;

  INSERT INTO data_migrations (name) VALUES ('stream_move_bits_2026_09');
END $$;

-- Who may VIEW this channel (the effective row: parent for a thread).
-- Conversations never call this; channelVisibleSql keeps that branch as
-- channel_members only.
CREATE OR REPLACE FUNCTION channel_viewable(p_channel_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_server_id UUID;
  v_owner_id UUID;
  v_everyone_id UUID;
  v_base BIGINT;
  v_role_deny BIGINT;
  v_role_allow BIGINT;
  v_member_deny BIGINT;
  v_member_allow BIGINT;
  v_admin BIGINT := 8;
  v_view BIGINT := 64;
BEGIN
  SELECT c.server_id, s.owner_id
    INTO v_server_id, v_owner_id
    FROM channels c
    JOIN servers s ON s.id = c.server_id
   WHERE c.id = p_channel_id AND c.kind = 'server';

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_owner_id = p_user_id THEN
    RETURN TRUE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM server_members
     WHERE server_id = v_server_id AND user_id = p_user_id
  ) THEN
    RETURN FALSE;
  END IF;

  SELECT id INTO v_everyone_id
    FROM roles
   WHERE server_id = v_server_id AND is_everyone;

  IF v_everyone_id IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT COALESCE((
           SELECT r.permissions FROM roles r WHERE r.id = v_everyone_id
         ), 0)
         | COALESCE((
           SELECT bit_or(r.permissions)
             FROM member_roles mr
             JOIN roles r ON r.id = mr.role_id
            WHERE mr.server_id = v_server_id AND mr.user_id = p_user_id
         ), 0)
    INTO v_base;

  IF (v_base & v_admin) <> 0 THEN
    RETURN TRUE;
  END IF;

  SELECT COALESCE(o.allow, 0), COALESCE(o.deny, 0)
    INTO v_role_allow, v_role_deny
    FROM (SELECT 1) AS _
    LEFT JOIN channel_overwrites o
      ON o.channel_id = p_channel_id
     AND o.target_type = 'role'
     AND o.target_id = v_everyone_id;
  v_base := (v_base & ~COALESCE(v_role_deny, 0)) | COALESCE(v_role_allow, 0);

  SELECT COALESCE(bit_or(o.deny), 0), COALESCE(bit_or(o.allow), 0)
    INTO v_role_deny, v_role_allow
    FROM channel_overwrites o
   WHERE o.channel_id = p_channel_id
     AND o.target_type = 'role'
     AND o.target_id <> v_everyone_id
     AND o.target_id IN (
       SELECT mr.role_id FROM member_roles mr
        WHERE mr.server_id = v_server_id AND mr.user_id = p_user_id
     );
  v_base := (v_base & ~COALESCE(v_role_deny, 0)) | COALESCE(v_role_allow, 0);

  SELECT o.allow, o.deny
    INTO v_member_allow, v_member_deny
    FROM channel_overwrites o
   WHERE o.channel_id = p_channel_id
     AND o.target_type = 'member'
     AND o.target_id = p_user_id;
  IF FOUND THEN
    v_base := (v_base & ~v_member_deny) | v_member_allow;
  END IF;

  RETURN (v_base & v_view) <> 0;
END;
$$;

-- ---------------------------------------------------------------- community home (Baú)
--
-- Durable media feed per server. Not a channel type. Drafts / scheduled posts
-- are staff-only; members only ever see status = published. Members-only
-- visibility strips body/media on the wire unless the viewer has MANAGE_SERVER
-- or the VIP cargo. Likes are a unique (post_id, user_id) pair, never a counter
-- column. Media bytes live in object storage under community-home/{serverId}/;
-- YouTube, TikTok, Instagram, and Twitch are URL-only. Schedule is first-class:
-- scheduled_at + IANA timezone,
-- published by an in-process catch-up on the single Node process (no worker).

CREATE TABLE IF NOT EXISTS community_home_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  teaser TEXT,
  visibility TEXT NOT NULL DEFAULT 'free',
  status TEXT NOT NULL DEFAULT 'draft',
  comments_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  media_kind TEXT,
  media_name TEXT,
  media_content_type TEXT,
  media_byte_size BIGINT,
  media_storage_key TEXT,
  media_youtube_url TEXT,
  scheduled_at TIMESTAMPTZ,
  schedule_timezone TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE community_home_posts DROP CONSTRAINT IF EXISTS community_home_posts_visibility_check;
  ALTER TABLE community_home_posts
    ADD CONSTRAINT community_home_posts_visibility_check
    CHECK (visibility IN ('free', 'members'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE community_home_posts DROP CONSTRAINT IF EXISTS community_home_posts_status_check;
  ALTER TABLE community_home_posts
    ADD CONSTRAINT community_home_posts_status_check
    CHECK (status IN ('draft', 'published', 'scheduled'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  -- DROP first so an existing install replaces the old enum (no twitch,
  -- tiktok, or instagram) instead of hitting a duplicate-name error that this
  -- handler would swallow.
  ALTER TABLE community_home_posts DROP CONSTRAINT IF EXISTS community_home_posts_media_kind_check;
  ALTER TABLE community_home_posts
    ADD CONSTRAINT community_home_posts_media_kind_check
    CHECK (
      media_kind IS NULL
      OR media_kind IN ('image', 'video', 'youtube', 'twitch', 'tiktok', 'instagram', 'file')
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Feed: published newest-first per server. Partial so drafts/scheduled stay
-- out of the hot index members walk.
CREATE INDEX IF NOT EXISTS idx_community_home_posts_feed
  ON community_home_posts (server_id, published_at DESC)
  WHERE status = 'published';

-- Staff drafts list.
CREATE INDEX IF NOT EXISTS idx_community_home_posts_staff
  ON community_home_posts (server_id, updated_at DESC);

-- Schedule catch-up: due rows only.
CREATE INDEX IF NOT EXISTS idx_community_home_posts_due
  ON community_home_posts (scheduled_at)
  WHERE status = 'scheduled';

CREATE TABLE IF NOT EXISTS community_home_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES community_home_posts(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_community_home_comments_post
  ON community_home_comments (post_id, created_at DESC);

-- The one post an owner keeps at the top: a welcome, a video, the rules. A
-- timestamp rather than a boolean so the feed can order by it and support can
-- see when it was set.
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;

-- ONE PINNED POST PER SERVER, enforced here rather than in the service: a
-- wall of pinned posts is just a feed with extra steps, and two writers
-- racing to pin must not both win. The service unpins the previous one in the
-- same transaction, so this index is the backstop, not the error path.
CREATE UNIQUE INDEX IF NOT EXISTS idx_community_home_posts_pinned_one
  ON community_home_posts (server_id)
  WHERE pinned_at IS NOT NULL;

-- WHEN A PUBLISHED POST HAS BEEN ANNOUNCED BY PUSH (`bau_post_push`,
-- services/community-home-push.ts). Stamped by one UPDATE ... RETURNING, so the
-- machine that gets the row back is the only one that sends: exactly once
-- across API instances, across the publish route and the sweep, and across an
-- unpublish followed by a publish. Stamped even when nothing is sent, so
-- turning the flag on never announces what was published while it was off.
-- The existing published posts are backfilled ONCE, in the block that adds the
-- column, because this file runs on every boot and a plain UPDATE here would
-- also swallow the pushes of posts published just before a restart.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'community_home_posts'
       AND column_name = 'push_claimed_at'
  ) THEN
    ALTER TABLE community_home_posts ADD COLUMN push_claimed_at TIMESTAMPTZ;
    UPDATE community_home_posts
       SET push_claimed_at = COALESCE(published_at, NOW())
     WHERE status = 'published';
  END IF;
END $$;

-- The sweep asks "any published post nobody has announced?" every 30 s across
-- every server; this keeps that a lookup of the (almost always empty) set.
CREATE INDEX IF NOT EXISTS idx_community_home_posts_unannounced
  ON community_home_posts (published_at)
  WHERE status = 'published' AND push_claimed_at IS NULL;

-- How far each person has read this server's Baú. Mirrors `channel_reads`:
-- one row per (server, person), stamped when the feed is opened. The unread
-- count is derived from it, never stored, so it cannot drift.
CREATE TABLE IF NOT EXISTS community_home_reads (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, user_id)
);

CREATE TABLE IF NOT EXISTS community_home_likes (
  post_id UUID NOT NULL REFERENCES community_home_posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_community_home_likes_user
  ON community_home_likes (user_id);

-- Pending media mint → claim. Same orphan-sweep idea as message_attachments:
-- an upload never attached to a post is deleted after a grace period.
CREATE TABLE IF NOT EXISTS community_home_media_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  uploader_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL,
  kind TEXT NOT NULL,
  claimed_post_id UUID REFERENCES community_home_posts(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE community_home_media_uploads DROP CONSTRAINT IF EXISTS community_home_media_uploads_kind_check;
  ALTER TABLE community_home_media_uploads
    ADD CONSTRAINT community_home_media_uploads_kind_check
    CHECK (kind IN ('image', 'video', 'file'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_community_home_media_unclaimed
  ON community_home_media_uploads (created_at)
  WHERE claimed_post_id IS NULL AND verified_at IS NULL;

-- Image scanning for Baú media, the same verdict columns and the same meaning
-- as on `message_attachments` (see the long comment there and
-- docs/CONTENT_SAFETY.md). The scan runs on `POST .../home/media/claim`, before
-- `verified_at` is set, and nothing can put an unverified upload on a post, so
-- a refused image never reaches a feed.
--
-- `quarantined_at` is the same evidence hold: a rejected upload stays unclaimed
-- and unverified, which is exactly what the orphan sweep deletes within the
-- hour, so the sweep skips it and `sweepQuarantinedCommunityHomeMedia` expires
-- it after CONTENT_SCAN_QUARANTINE_DAYS instead (never, for an illegal label).
ALTER TABLE community_home_media_uploads
  ADD COLUMN IF NOT EXISTS scan_status TEXT NOT NULL DEFAULT 'unscanned';
ALTER TABLE community_home_media_uploads ADD COLUMN IF NOT EXISTS scan_provider TEXT;
ALTER TABLE community_home_media_uploads ADD COLUMN IF NOT EXISTS scan_score REAL;
ALTER TABLE community_home_media_uploads ADD COLUMN IF NOT EXISTS scan_labels JSONB;
ALTER TABLE community_home_media_uploads ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ;
ALTER TABLE community_home_media_uploads ADD COLUMN IF NOT EXISTS quarantined_at TIMESTAMPTZ;

-- Added once, never dropped and re-added (a re-add re-validates every row under
-- a strong lock on each schema run).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'community_home_media_uploads_scan_status_check'
       AND conrelid = 'community_home_media_uploads'::regclass
  ) THEN
    ALTER TABLE community_home_media_uploads
      ADD CONSTRAINT community_home_media_uploads_scan_status_check
      CHECK (scan_status IN ('unscanned', 'skipped', 'pass', 'flagged', 'rejected', 'error'));
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_community_home_media_quarantined
  ON community_home_media_uploads (quarantined_at) WHERE quarantined_at IS NOT NULL;

-- The phone cut of a post's uploaded video: the vertical (9:16) edit a phone
-- plays instead of the landscape one. A second stored object on the same row,
-- through the same mint / PUT / claim and the same size, type and HEAD checks
-- as the main media, so its upload row is the same kind of row and the orphan
-- sweep and the delete path treat it the same way. NULL on every post that
-- does not have one. Only ever set when media_kind = 'video', and always a
-- video itself (the service enforces both; the CHECK is the backstop). Served
-- only while the runtime flag `bau_mobile_rendition` is on for the server.
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS mobile_media_name TEXT;
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS mobile_media_content_type TEXT;
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS mobile_media_byte_size BIGINT;
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS mobile_media_storage_key TEXT;

-- Added once, never dropped and re-added: a re-add re-validates every row
-- under a strong lock on each schema run.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'community_home_posts_mobile_media_check'
       AND conrelid = 'community_home_posts'::regclass
  ) THEN
    ALTER TABLE community_home_posts
      ADD CONSTRAINT community_home_posts_mobile_media_check
      CHECK (mobile_media_storage_key IS NULL OR media_kind = 'video');
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- The cover of a post's uploaded video: the picture the player shows before
-- play, chosen by the author (a frame of the video they picked in the
-- composer, or an image they uploaded). Without one the player paints the
-- video's first frame, which is what every video had before. Same mint / PUT /
-- claim as any Baú image (type allowlist, byte sniff, HEAD), so its upload row
-- is an ordinary one and the orphan sweep and the delete path treat it the
-- same way. Only ever set when media_kind = 'video' (the service enforces it;
-- the CHECK is the backstop). Served only while the runtime flag
-- `bau_custom_cover` is on for the server.
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS poster_storage_key TEXT;
ALTER TABLE community_home_posts ADD COLUMN IF NOT EXISTS poster_content_type TEXT;

-- Added once, never dropped and re-added (same reasoning as the phone cut's).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'community_home_posts_poster_check'
       AND conrelid = 'community_home_posts'::regclass
  ) THEN
    ALTER TABLE community_home_posts
      ADD CONSTRAINT community_home_posts_poster_check
      CHECK (poster_storage_key IS NULL OR media_kind = 'video');
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- The rollout flag above only decides whether a client may offer Baú at all.
-- Each server opts in separately, and existing servers stay off.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_home_enabled BOOLEAN NOT NULL DEFAULT FALSE;
-- Bumped by every write of community_home_enabled, in the same UPDATE, so the
-- row lock orders it: the member's open app keeps the value with the highest
-- version and a late or duplicated community-home-update frame cannot undo a
-- newer flip. Same idea as permissions_version.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS community_home_version INTEGER NOT NULL DEFAULT 0;

-- Automatic translation of a published Baú post, one row per (post, language).
-- Written by the background job in services/community-home-translation.ts,
-- behind the runtime flag `community_home_translation`; empty on every
-- deployment that never turns it on. `source_hash` is md5 of the title,
-- teaser and body the translation was made from (see translationSourceHash),
-- so an edit makes a row stale without anything having to delete it: the read
-- compares and serves the original instead, and the sweep makes a fresh one.
-- `same_language` rows are the answer "the post is already in `lang`": no
-- text, but the sweep must not ask again. New tables only: nothing here
-- alters or rewrites an existing one.
CREATE TABLE IF NOT EXISTS community_home_post_translations (
  post_id UUID NOT NULL REFERENCES community_home_posts(id) ON DELETE CASCADE,
  lang TEXT NOT NULL,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  teaser TEXT,
  source_lang TEXT,
  same_language BOOLEAN NOT NULL DEFAULT FALSE,
  source_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, lang)
);

-- The claim. A translation is a network call, so it is never made inside a
-- transaction; what keeps two API instances from translating the same post
-- twice is this row, taken with one atomic INSERT ... ON CONFLICT whose WHERE
-- is the lease and the backoff. `attempts` counts tries for one `source_hash`;
-- an edit starts it over.
CREATE TABLE IF NOT EXISTS community_home_translation_jobs (
  post_id UUID NOT NULL REFERENCES community_home_posts(id) ON DELETE CASCADE,
  lang TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ,
  last_error TEXT,
  PRIMARY KEY (post_id, lang)
);

-- What the instance has spent today, shared by every API machine, so the
-- daily cap means the deployment and not one process.
CREATE TABLE IF NOT EXISTS community_home_translation_usage (
  day DATE PRIMARY KEY,
  chars BIGINT NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0
);

-- Automatic subtitles of an uploaded Baú video, behind the runtime flag
-- `community_home_video_captions` (services/community-home-captions.ts).
--
-- The worker's job is a `speech_jobs` row like a voice note's, keyed by the
-- POST rather than an attachment: the column and the kind are added here,
-- after `community_home_posts` exists, because speech_jobs is created long
-- before it. The constraint rewrites are guarded so a boot that finds them
-- already in place takes no lock on the table.
ALTER TABLE speech_jobs ADD COLUMN IF NOT EXISTS post_id UUID
  REFERENCES community_home_posts(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'speech_jobs'::regclass
       AND conname = 'speech_jobs_kind_check'
       AND pg_get_constraintdef(oid) LIKE '%community_home_captions%'
  ) THEN
    ALTER TABLE speech_jobs DROP CONSTRAINT IF EXISTS speech_jobs_kind_check;
    ALTER TABLE speech_jobs ADD CONSTRAINT speech_jobs_kind_check CHECK (
      kind IN ('voice_note', 'voice_transcode', 'party_question', 'community_home_captions')
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'speech_jobs'::regclass
       AND conname = 'speech_jobs_check'
       AND pg_get_constraintdef(oid) LIKE '%post_id%'
  ) THEN
    ALTER TABLE speech_jobs DROP CONSTRAINT IF EXISTS speech_jobs_check;
    ALTER TABLE speech_jobs ADD CONSTRAINT speech_jobs_check CHECK (
      kind = 'party_question' OR attachment_id IS NOT NULL OR post_id IS NOT NULL
    );
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- One captions job per post EVER, like one transcription per note: the
-- enqueue's dedupe. Replacing a post's video deletes the row, so the next
-- enqueue (or the sweep) makes a fresh one for the new file.
CREATE UNIQUE INDEX IF NOT EXISTS idx_speech_jobs_kind_post
  ON speech_jobs (kind, post_id) WHERE post_id IS NOT NULL;

-- The tracks. One row per (post, language): the transcription itself
-- (`is_source`) and its translations, cues as JSONB ({start, end, text},
-- seconds) because a translation swaps the words and keeps the timings, and
-- the WebVTT is rendered on read. `media_key` is the object the sound came
-- from: a read serves only rows whose key is still the post's, so a replaced
-- video never shows the old subtitles even before anything deletes them.
-- `source_hash` is md5 of the source cues (`captionCuesHash`): a translated
-- row made from an older transcription is stale and not served.
CREATE TABLE IF NOT EXISTS community_home_post_captions (
  post_id UUID NOT NULL REFERENCES community_home_posts(id) ON DELETE CASCADE,
  lang TEXT NOT NULL,
  is_source BOOLEAN NOT NULL,
  media_key TEXT NOT NULL,
  cues JSONB NOT NULL,
  source_lang TEXT,
  source_hash TEXT NOT NULL,
  -- The speech provider for the source, the translation model otherwise.
  made_by TEXT NOT NULL,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, lang)
);

-- The claim for one caption translation, the same shape and the same reason
-- as community_home_translation_jobs: a translation is a network call, never
-- made in a transaction, and two processes must not both pay for it.
CREATE TABLE IF NOT EXISTS community_home_caption_translation_jobs (
  post_id UUID NOT NULL REFERENCES community_home_posts(id) ON DELETE CASCADE,
  lang TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ,
  last_error TEXT,
  PRIMARY KEY (post_id, lang)
);

-- Watch party scheduling: an admin/mod announces the next session on a
-- channel ("Cinemoon, sexta 21h, filme X"), members opt into a reminder, and
-- the session flips live on its own when somebody starts sharing (see
-- markChannelSessionLive in services/channel-sessions.ts; stopping the share
-- does NOT end it, only the sweeps and Encerrar do). Attached to any
-- channel id, not only a future `watch_party` channel kind, so scheduling
-- ships independently of that channel-type work.
CREATE TABLE IF NOT EXISTS channel_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  server_id UUID REFERENCES servers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  cover_image_key TEXT,
  starts_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  ALTER TABLE channel_sessions DROP CONSTRAINT IF EXISTS channel_sessions_status_check;
  ALTER TABLE channel_sessions
    ADD CONSTRAINT channel_sessions_status_check
    CHECK (status IN ('scheduled', 'live', 'ended', 'cancelled'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- One upcoming/live session per channel is the product shape (the card at
-- the top of the channel only ever shows one), enforced here rather than
-- trusted to the API layer.
CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_sessions_one_active_per_channel
  ON channel_sessions (channel_id)
  WHERE status IN ('scheduled', 'live');

CREATE INDEX IF NOT EXISTS idx_channel_sessions_due
  ON channel_sessions (status, starts_at);

CREATE INDEX IF NOT EXISTS idx_channel_sessions_server
  ON channel_sessions (server_id, status);

-- Who asked to be reminded. `notified_before_at` fires at T-10 minutes,
-- `notified_live_at` fires when the session flips live; each is a one-shot
-- timestamp so the minute-tick job never double-sends either reminder.
CREATE TABLE IF NOT EXISTS channel_session_reminders (
  session_id UUID NOT NULL REFERENCES channel_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notified_before_at TIMESTAMPTZ,
  notified_live_at TIMESTAMPTZ,
  PRIMARY KEY (session_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_session_reminders_due
  ON channel_session_reminders (session_id)
  WHERE notified_before_at IS NULL OR notified_live_at IS NULL;

-- Watch party channels. A `watch_party` row is a voice room whose stage is
-- gated by START_WATCH_PARTY (bit 23 = 8388608) instead of STREAM; joining is
-- still VIEW + CONNECT. Clients that predate the type see a plain voice
-- channel (the API keeps listing it with the same shape).
DO $$
BEGIN
  ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
  ALTER TABLE channels
    ADD CONSTRAINT channels_type_check
    CHECK (type IN ('text', 'voice', 'category', 'thread', 'watch_party'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- START_WATCH_PARTY goes to whoever already runs the channels
-- (MANAGE_CHANNELS, bit 4 = 16) and to the seeded Moderator cargo, which is
-- the "admins and mods" the product promises. Never to @everyone: the whole
-- point is that the audience cannot take the stage. One-shot via
-- data_migrations, same reason as stream_move_bits_2026_09 above.
DO $$
DECLARE
  manage_channels CONSTANT BIGINT := 16;
  start_watch_party CONSTANT BIGINT := 8388608;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'start_watch_party_bit_2026_09'
  ) THEN
    RETURN;
  END IF;

  UPDATE roles
     SET permissions = permissions | start_watch_party
   WHERE NOT is_everyone
     AND ((permissions & manage_channels) = manage_channels
          OR system_key = 'moderator');

  UPDATE servers
     SET permissions_version = permissions_version + 1;

  INSERT INTO data_migrations (name) VALUES ('start_watch_party_bit_2026_09');
END $$;

-- MANAGE_MUSIC (bit 24 = 16777216): skip, pause, reorder and stop the music
-- queue in a voice call. Goes to whoever may already mute people in voice
-- (MUTE_MEMBERS, bit 14 = 16384) and to the seeded Moderator cargo, never to
-- @everyone: adding a song needs only SPEAK, and everybody may remove their
-- own. One-shot via data_migrations, like start_watch_party_bit_2026_09.
DO $$
DECLARE
  mute_members CONSTANT BIGINT := 16384;
  manage_music CONSTANT BIGINT := 16777216;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'manage_music_bit_2026_09'
  ) THEN
    RETURN;
  END IF;

  -- Only the servers whose cargos actually changed get a version bump.
  WITH changed AS (
    UPDATE roles
       SET permissions = permissions | manage_music
     WHERE NOT is_everyone
       AND (permissions & manage_music) = 0
       AND ((permissions & mute_members) = mute_members
            OR system_key = 'moderator')
    RETURNING server_id
  )
  UPDATE servers
     SET permissions_version = permissions_version + 1
   WHERE id IN (SELECT DISTINCT server_id FROM changed);

  INSERT INTO data_migrations (name) VALUES ('manage_music_bit_2026_09');
END $$;

-- ---------------------------------------------------------------------------
-- Live HLS retention (docs/voice-backends.md). One row per egress run
-- (`reconcileLiveHls` in `server/src/voice/hls-egress.ts` starting/stopping a
-- Track Composite egress). `object_prefix` is the exact string every object
-- written by that run starts with (`live/<channelId>/<startedAt>`, both the
-- segments and the two playlist objects share it because LiveKit's
-- `filenamePrefix` and the `startedAt`-named playlists are all built from the
-- same string in `hls-egress.ts`) -- the cleanup sweep in
-- `server/src/voice/hls-cleanup.ts` deletes only objects under this prefix
-- and nothing else, which is the whole safety property of that sweep.
--
-- NOTE for a future merge with `origin/feat/watch-party-schedule`: that
-- branch, as of this writing, defines its own `channel_sessions` table for
-- scheduled watch parties. This table is deliberately named `hls_sessions`
-- and scoped to one egress run rather than one scheduled event, so the two
-- do not collide; reconciling them (e.g. `hls_sessions.channel_session_id`
-- referencing `channel_sessions.id`) is future work, not done here.
CREATE TABLE IF NOT EXISTS hls_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id    UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  object_prefix TEXT NOT NULL UNIQUE,
  started_at    TIMESTAMPTZ NOT NULL,
  ended_at      TIMESTAMPTZ,
  keep_replay   BOOLEAN NOT NULL DEFAULT FALSE,
  cleaned_at    TIMESTAMPTZ
);

-- The cleanup sweep's claim query: rows not yet cleaned, ended a while ago.
CREATE INDEX IF NOT EXISTS idx_hls_sessions_cleanup
  ON hls_sessions (ended_at)
  WHERE cleaned_at IS NULL AND ended_at IS NOT NULL;

-- The LiveKit egress id behind the session: the boot reconcile stops it when
-- a previous process died mid-share, and the sweep deletes the manifest the
-- egress writes beside (not under) the session prefix, `live/<channel>/<id>.json`.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS egress_id TEXT;

-- Which rung of the adaptive ladder this row is (`1080p30`, `720p30`, ...).
-- One egress encodes one profile, so a ladder is one row per rendition, all
-- sharing a `started_at` and differing only in the `-<rung>` suffix on
-- `object_prefix`. NULL is a pre-ladder row: one rendition, no suffix.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS rung TEXT;

-- The playlist proxy builds a session's master playlist by listing its rungs.
CREATE INDEX IF NOT EXISTS idx_hls_sessions_channel_prefix
  ON hls_sessions (channel_id, object_prefix)
  WHERE cleaned_at IS NULL;

-- Enough to ADOPT a session back after the API restarts, rather than ending it
-- and stopping a transcode the media box is still happily running. The peer id
-- is what `reconcileLiveHls` compares against when the presenter's client
-- resumes (it keeps its peer id across a restart), and the track sid is what it
-- compares to decide the egress is bound to a dead track.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS presenter_peer_id TEXT;
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS video_track_id TEXT;

-- LIVE_HLS_VOICE_TRACK: the camera/voice slot's SEPARATE audio sid, when it
-- has one (CAMERA_RUNG_WITH_VOICE or VOICE_RUNG). NULL for every ladder rung
-- and for a plain, silent CAMERA_RUNG. Without this column a restart could
-- only adopt a voice-carrying slot by guessing which of its two track ids
-- video_track_id held, which is what left an adopted VOICE_RUNG mislabelled
-- as a silent camera row until the next reconcile forced a restart to fix
-- it — see the comment on adoptCameraEgress in hls-egress.ts.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS audio_track_id TEXT;

-- Access to a live stream taken away while tokens for it were still good
-- (`voice/hls-revocation-store.ts`): read at boot, so a restart does not hand
-- the stream back. Times are the API's clock in milliseconds, the clock the
-- tokens carry. `only` NULL is everyone, minus `except`. A row is deleted once
-- every token it could catch has expired. No foreign key: adding one would
-- lock `channels`, and a row is gone within hours anyway.
CREATE TABLE IF NOT EXISTS hls_revocations (
  id               BIGSERIAL PRIMARY KEY,
  channel_id       UUID NOT NULL,
  revoked_at_ms    BIGINT NOT NULL,
  expires_at_ms    BIGINT NOT NULL,
  only_user_ids    TEXT[],
  except_user_ids  TEXT[]
);

CREATE INDEX IF NOT EXISTS idx_hls_revocations_expiry
  ON hls_revocations (expires_at_ms);

-- The boot reconcile looks a session up by the egress the media server reports.
CREATE INDEX IF NOT EXISTS idx_hls_sessions_egress
  ON hls_sessions (egress_id)
  WHERE egress_id IS NOT NULL AND cleaned_at IS NULL;

-- WHICH API PROCESS OWNS THIS SESSION. NULL is "nobody in particular": every
-- row written before this column, and every row on a single-process
-- deployment (`VOICE_REGISTRY` off), which is what a self-host runs. It is
-- stamped by the process that STARTS a session and re-stamped by the one that
-- ADOPTS it at boot, and it is read against `voice_instances.heartbeat_at`:
-- a row whose owner is still answering belongs to that owner, and a row that
-- is unowned or whose owner's heartbeat has expired is free.
--
-- Without it, the boot reconcile's founding assumption ("this process owns no
-- session at boot, so every open row is stale") is a promise that machine B
-- will adopt machine A's live egresses and end the rows for anything LiveKit
-- did not list for it, i.e. that every rolling deploy kills a live watch
-- party. See `server/src/voice/hls-ownership.ts`.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS instance_id TEXT;

-- The owner lookup: open rows, by owner.
CREATE INDEX IF NOT EXISTS idx_hls_sessions_instance
  ON hls_sessions (instance_id)
  WHERE instance_id IS NOT NULL AND cleaned_at IS NULL;

-- LL-HLS (docs/plans/LL_HLS.md, task L1.5). Which driver produced this row.
-- 'conventional' is every row before this column existed, and every one this
-- deployment will ever write while LIVE_HLS_LL is off: a `pqp-remux` session
-- is never started unless the flag, the allowlist and the party's own
-- request all say so (`resolveHlsMode` in `hls-remux.ts`). A 'll' row has no
-- `egress_id` at all -- there is no LiveKit egress behind it -- and
-- `remux_session_id` is its handle on the remux box's own control API
-- instead (`POST/DELETE/GET /sessions`, `packages/shared/hls-remux-control.ts`).
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'conventional';

DO $$
BEGIN
  ALTER TABLE hls_sessions DROP CONSTRAINT IF EXISTS hls_sessions_mode_check;
  ALTER TABLE hls_sessions
    ADD CONSTRAINT hls_sessions_mode_check
    CHECK (mode IN ('conventional', 'll'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- The remux box's own id for the session (its `sessionId`, the idempotency
-- key `POST /sessions` was called with). NULL for every 'conventional' row.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS remux_session_id TEXT;

-- The two fields the LL playlist front (`L2.x`) will need and the ones
-- `pqp-remux` was actually started with, stored rather than re-derived from
-- environment at read time: an operator changing `LIVE_HLS_REMUX_ORIGIN_URL`
-- mid-party must not rewrite the URL a viewer already has. `part_target_ms`
-- is `PART_MS` from the start request; `origin_base_url` is where the parts
-- and playlists this session writes are actually served from (the egress
-- box's Caddy, `docs/plans/LL_HLS.md` §1 -- "Where the parts are served
-- from"), distinct from `LIVE_HLS_REMUX_CONTROL_URL`, which is the control
-- plane this row was started through and never serves media.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS part_target_ms INTEGER;
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS origin_base_url TEXT;

-- WHICH WATCH PARTY ASKED FOR THIS SESSION, recorded when the session starts
-- rather than looked up when it ends. A demotion has to clear
-- `channel_sessions.low_latency_requested` for the party that asked, and
-- "whatever is live on this channel right now" is a different question with
-- the same answer only most of the time: a cleanup that runs late (a retry
-- after a database failure, a slow monitor tick) would otherwise clear a
-- NEWER party's request, silently downgrading a party that never had
-- anything go wrong (a Farol finding on PR #618). NULL on every row written
-- before this column, and on a session started with no live party row, in
-- which case a demotion falls back to its five-minute in-memory memo and
-- says so.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS watch_party_session_id UUID;

-- The boot reconcile's LL half looks a session up by the remux box's own id,
-- the same way the conventional half does by `egress_id`.
CREATE INDEX IF NOT EXISTS idx_hls_sessions_remux
  ON hls_sessions (remux_session_id)
  WHERE remux_session_id IS NOT NULL AND cleaned_at IS NULL;

-- A stop was requested but the box has not confirmed it (a failed or
-- timed-out DELETE): the row is neither "running" nor "ended", it is
-- "trying to end". `ended_at` stays NULL until the box actually confirms,
-- so a row like this is never adopted as live (`hls-remux.ts` excludes it)
-- and never silently forgotten either -- the next start attempt for the
-- channel, or the next boot sweep, retries the DELETE, paced by
-- `stop_attempts` (a Farol review of PR #580's third round: a failed DELETE
-- must not just be dropped).
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS stopping_at TIMESTAMPTZ;
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS stop_attempts INTEGER NOT NULL DEFAULT 0;

-- THE EGRESS RUNS BEHIND ONE LADDER RUNG, for a watch party that restarted
-- its transcode IN PLACE (`restartRoomInPlace` in hls-egress.ts). A rung row
-- is one rendition of one session for the whole party; each restart of its
-- egress (it died, its playlist stuck, the presenter's screen track was
-- replaced) writes under its own names (`<startedAt>-<rung>-r<ms>...`) and
-- appends one entry here: `{"suffix":"-r<ms>","base":<media sequence of its
-- first segment>}`. The playlist proxy stitches every run into one live
-- playlist with `#EXT-X-DISCONTINUITY` between them, the replay and the film
-- download read every run in order. NULL is the only shape a row had before:
-- one run, the legacy names, base 0.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS runs JSONB;

-- A MODERATOR DELETED THIS RECORDING (`DELETE .../watch-party/history/:sessionAt`).
-- Stamped on EVERY row of the broadcast (every rung, the camera, the mic, an LL
-- row) in one statement, so the history list, the replay and download doors and
-- the availability predicate refuse it from that instant, whatever storage is
-- doing. The retention sweep then treats the row as due at once, regardless of
-- `keep_replay`, and removes the objects through its usual guarded path; the
-- row stays behind as a tombstone (`cleaned_at` set too) so counters stay
-- honest. NULL on every row written before this existed. No index: the sweep's
-- claim query already walks `idx_hls_sessions_cleanup`.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- WHO IS PRESENTING, AS A PERSON (users.id), for an LL session: the peer id
-- beside it changes on every reconnect that cannot resume, and a page reload
-- leaves no seat anywhere that still names the person. The machine a session
-- is handed to reads this to tell "the same presenter came back" (continue the
-- session, rebind the box) from "somebody else is presenting" (a new one).
-- Plain TEXT, no foreign key: it is a comparison key, and a deleted account
-- must not block ending the row. NULL on every row written before it.
ALTER TABLE hls_sessions ADD COLUMN IF NOT EXISTS presenter_user_id TEXT;

-- One-time host acknowledgment sheet: "you're responsible for what you
-- stream". Shown once per user per server the first time they start a
-- watch-party / HLS broadcast in that server; never again once confirmed.
CREATE TABLE IF NOT EXISTS hls_host_acks (
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server_id         UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  acknowledged_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, server_id)
);

-- Slow mode's clock. One row per (channel, sender) holding when that person
-- last had a message accepted in that channel; `channels.slowmode_seconds` is
-- compared against it at send time, so lowering a channel's interval frees
-- everyone immediately instead of leaving them held under the old number.
--
-- This is a table rather than a `Map` in the API process on purpose: module
-- state is per machine, `pqp-api` is heading for a second replica, and a
-- sender whose two requests land on different machines would otherwise get
-- two sends out of a one-send budget. The single upsert in
-- services/slow-mode.ts takes a row lock, so two concurrent sends from the
-- same person serialise and exactly one is charged.
--
-- Rows are worth nothing once the interval has passed; the retention sweep
-- drops the stale ones (services/retention.ts) and a dropped channel or user
-- takes its rows with it.
CREATE TABLE IF NOT EXISTS channel_slowmode_sends (
  channel_id    UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_sent_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, user_id)
);

-- The sweep's claim query: everything older than the longest possible wait.
CREATE INDEX IF NOT EXISTS idx_channel_slowmode_sends_stale
  ON channel_slowmode_sends (last_sent_at);
-- Voice occupancy history: how many people were in calls, minute by minute,
-- split by the media path the room was running on.
--
-- WHY A TABLE AT ALL. `GET /api/admin/metrics` answers "right now", its
-- counters are per process, and every deploy resets them. So the one question
-- an operator actually asks after a spike ("how many people were on a call at
-- the peak last Saturday, and did the SFU carry them?") had no answer
-- anywhere. This is that answer, written by one sampler in the cold-job
-- process (`services/voice-occupancy.ts`).
--
-- `bucket_at` is the sample minute, truncated, and it is the PRIMARY KEY on
-- purpose: two processes running the sampler during a worker rollout write
-- the same minute, and the upsert keeps the larger reading instead of two
-- rows. Idempotence is the double-write guard; there is no lock.
CREATE TABLE IF NOT EXISTS voice_occupancy_samples (
  bucket_at            TIMESTAMPTZ PRIMARY KEY,
  participants         INTEGER NOT NULL,
  mesh_participants    INTEGER NOT NULL,
  livekit_participants INTEGER NOT NULL,
  rooms                INTEGER NOT NULL,
  mesh_rooms           INTEGER NOT NULL,
  livekit_rooms        INTEGER NOT NULL,
  largest_room         INTEGER NOT NULL
);

-- One row per reporting day, the peak of each series over that day.
--
-- Kept forever (365 rows a year), because it is what the daily chart reads and
-- it is the half that must outlive the minute rows. Maintained incrementally
-- by the sampler (a GREATEST upsert per tick, no scan) and reconciled from the
-- minute rows daily, so a process that was down for an hour heals itself.
--
-- The peaks are independent maxima: `peak_participants` is not necessarily
-- `peak_mesh + peak_livekit`, because the busiest minute for one path is
-- rarely the busiest minute overall. The dashboard says so.
CREATE TABLE IF NOT EXISTS voice_occupancy_daily (
  day               DATE PRIMARY KEY,
  peak_participants INTEGER NOT NULL,
  peak_mesh         INTEGER NOT NULL,
  peak_livekit      INTEGER NOT NULL,
  peak_rooms        INTEGER NOT NULL,
  peak_largest_room INTEGER NOT NULL,
  samples           INTEGER NOT NULL DEFAULT 0
);
-- ---------------------------------------------------------------------------
-- The watch party as an event with a host.
--
-- `channel_sessions` shipped (PR #352) as an announcement: a title, a time,
-- and reminders. What it never had was an owner or a lifecycle, so a party
-- had no name of its own while it ran, nobody was in charge of it, and the
-- only way to start one was to walk into the room and press Share.
--
-- ONE TABLE, NOT TWO. Everything below extends this row rather than adding a
-- `watch_parties` table beside it. `channel_sessions` already carries the
-- title, the channel, the creator and the reminder subscriptions, and its
-- partial unique index already says "one active per channel", which is the
-- cardinality a party wants. A scheduled session that goes live keeps its id,
-- so "the thing I was reminded about" and "the thing on air" are one row with
-- one history. The state machine lives in
-- `packages/shared/src/watch-party-session.ts`; the argument is in
-- `docs/WATCH_PARTY.md`.
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS host_user_id UUID REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS options JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS went_live_at TIMESTAMPTZ;
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;
-- Stamped when the host's last socket goes away; cleared when they come back.
-- `WATCH_PARTY_HOST_GRACE_MS` after this the party ends unless a co-host has
-- taken it over. NULL is the normal state and means "the host is here".
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS host_disconnected_at TIMESTAMPTZ;

-- Every row that predates the host column was created by its host: before
-- this there was no way to schedule a session for somebody else.
UPDATE channel_sessions SET host_user_id = created_by WHERE host_user_id IS NULL;

-- A `draft` has no time yet. It is being set up, and the host has not decided
-- whether it is starting now or on Friday, so `starts_at` has to be nullable.
-- Nothing else reads it without a status filter that excludes drafts
-- (`noShowSweep` and the T-10 reminders are both `status = 'scheduled'`).
ALTER TABLE channel_sessions ALTER COLUMN starts_at DROP NOT NULL;

DO $$
BEGIN
  ALTER TABLE channel_sessions DROP CONSTRAINT IF EXISTS channel_sessions_status_check;
  ALTER TABLE channel_sessions
    ADD CONSTRAINT channel_sessions_status_check
    CHECK (status IN ('draft', 'scheduled', 'live', 'ended', 'cancelled'));
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- A draft counts against the one-active-per-channel rule. Two people setting
-- up two different parties in the same room and both pressing Ir ao vivo is
-- the race this index exists to lose early and loudly.
DROP INDEX IF EXISTS idx_channel_sessions_one_active_per_channel;
CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_sessions_one_active_per_channel
  ON channel_sessions (channel_id)
  WHERE status IN ('draft', 'scheduled', 'live');

-- The sweep that ends a party whose host never came back reads this.
CREATE INDEX IF NOT EXISTS idx_channel_sessions_host_disconnected
  ON channel_sessions (host_disconnected_at)
  WHERE status = 'live' AND host_disconnected_at IS NOT NULL;

-- WHEN THE PICTURE WENT AWAY, and nothing else.
--
-- Stamped when the last screen share in the room stops, cleared the moment
-- anybody shares again. It is NOT the end of the party: a host who stops
-- sharing to switch windows, swap to a different film or hand the screen to
-- a co-host is still hosting, and until 2026-09-18 that click ended the show
-- for everybody (`markChannelSessionEnded` used to run straight off the
-- share-stop path). A party is live because somebody pressed Ir ao vivo; a
-- picture exists because somebody is sharing. Two facts, two columns.
--
-- The only thing that reads it is `sweepWatchPartiesWithoutShare`, the
-- generous bound that ends a party nobody ever put a picture back on
-- (`WATCH_PARTY_NO_SHARE_MINUTES`, default 15).
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS no_share_since TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_channel_sessions_no_share
  ON channel_sessions (no_share_since)
  WHERE status = 'live' AND no_share_since IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_channel_sessions_host
  ON channel_sessions (host_user_id, status);

-- Co-hosts. A list the host keeps: they can run the party (rename it, go
-- live, end it) and, if the host drops, claim the host role during the grace
-- window. They cannot edit this table, which is what keeps one chain of
-- authority instead of a mutual demotion match.
CREATE TABLE IF NOT EXISTS channel_session_cohosts (
  session_id UUID NOT NULL REFERENCES channel_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by UUID REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, user_id)
);

-- What "Ir ao vivo" changed about the channel, so ending the party can put it
-- back. A watch party sets the room's rules for the length of the show and
-- NOT for ever: a host who turned slow mode on for a film night must not
-- leave the channel throttled next Tuesday.
--
-- NULL / FALSE means "the party changed nothing here", which is also what a
-- party that never went live says, so an end that runs twice is a no-op.
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS restore_slowmode_seconds INTEGER;
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS stage_speak_applied BOOLEAN NOT NULL DEFAULT FALSE;

-- LL-HLS (`docs/plans/LL_HLS.md`, task L1.5): "Ir ao vivo com latência
-- baixa", carried on the party row rather than kept in `pqp-api`'s process
-- memory. Set by `POST /api/watch-parties/:id/state` on every `goLive`
-- (unconditionally, so a party going live again without asking does not
-- inherit a previous ask), read by `reconcileLiveHlsNow` once a sharer
-- actually appears. Durable on purpose: an in-memory version of this was a
-- Farol finding on PR #580 -- a restart mid-party made the very next
-- reconcile resolve `conventional` and stop the LL session boot adoption had
-- just brought back.
ALTER TABLE channel_sessions
  ADD COLUMN IF NOT EXISTS low_latency_requested BOOLEAN NOT NULL DEFAULT FALSE;

-- Who the host has personally put on the stage of a party whose floor is
-- closed (`guests != 'off'`). One row per person per party; the row is
-- what makes the SPEAK allow overwrite on the channel removable again when
-- the party ends, without having to guess which overwrites were ours.
--
-- CONVIDADOS (docs/plans/WATCH_PARTY_GUESTS.md §5.6): this table IS the
-- guests table now, unchanged shape, one word wiser. `accepted_at` is what
-- tells an "invited" row (called up, or approved off the request queue, has
-- not confirmed) from an "onAir" one (`accepted_at IS NOT NULL`, the person
-- pressed "Entrar no ar" and holds a slot). `WATCH_PARTY_MAX_GUESTS` bounds
-- the accepted rows, never the invited ones — an unanswered invitation does
-- not hold a slot.
CREATE TABLE IF NOT EXISTS channel_session_stage_invites (
  session_id UUID NOT NULL REFERENCES channel_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  PRIMARY KEY (session_id, user_id)
);

ALTER TABLE channel_session_stage_invites
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_channel_session_stage_invites_onair
  ON channel_session_stage_invites (session_id)
  WHERE accepted_at IS NOT NULL;

-- A viewer asking to come up. Deleted when the hand is lowered, when they are
-- put on the stage, and with the party; kept (not deleted) when the host
-- passes, so `declined_at` has a row to carry the five-minute cooldown on.
CREATE TABLE IF NOT EXISTS channel_session_raised_hands (
  session_id UUID NOT NULL REFERENCES channel_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  raised_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, user_id)
);

-- CONVIDADOS: a declined request survives instead of being deleted, so the
-- cooldown (`GUEST_REQUEST_COOLDOWN_MS`) has something to read. NULL means
-- "pending or never declined"; the queue query is `WHERE declined_at IS
-- NULL`. A withdraw still deletes the row outright — no cooldown for
-- changing your own mind.
ALTER TABLE channel_session_raised_hands
  ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_channel_session_raised_hands_queue
  ON channel_session_raised_hands (session_id, raised_at);


-- AutoMod: the rules a server enforces on a message before it lands.
--
-- One row per rule. `kind` picks the trigger (`keywords`, `invite_links`,
-- `mention_spam`); the other columns are the fields that trigger reads, and
-- the ones a kind does not use stay at their defaults. The action is always
-- "block the send and tell the author" (`message-rejected`, reason `automod`),
-- so there is no action column. Matching itself lives in
-- packages/shared/src/automod.ts, shared with the client's settings preview.
--
-- Exemptions are arrays of ids rather than join tables: a rule exempts a
-- handful of cargos and channels, they are read whole on every send, and a
-- deleted cargo or channel leaves a harmless dangling id that the next save
-- from the settings page drops.
--
-- Two optional actions ride along, the two Discord offers beside blocking:
-- `alert_channel_id` gets a post per hit (authored by the instance's AutoMod
-- pseudo-user, see services/automod.ts) and `timeout_minutes` times the author
-- out. The alert channel is a real FK so deleting the channel switches the
-- alert off rather than leaving the rule pointing at nothing.
CREATE TABLE IF NOT EXISTS automod_rules (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id           UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('keywords', 'invite_links', 'mention_spam')),
  enabled             BOOLEAN NOT NULL DEFAULT TRUE,
  keywords            TEXT[] NOT NULL DEFAULT '{}',
  allow_list          TEXT[] NOT NULL DEFAULT '{}',
  mention_limit       INTEGER NOT NULL DEFAULT 5 CHECK (mention_limit BETWEEN 1 AND 50),
  exempt_role_ids     UUID[] NOT NULL DEFAULT '{}',
  exempt_channel_ids  UUID[] NOT NULL DEFAULT '{}',
  custom_message      TEXT NOT NULL DEFAULT '' CHECK (char_length(custom_message) <= 150),
  alert_channel_id    UUID REFERENCES channels(id) ON DELETE SET NULL,
  timeout_minutes     INTEGER NOT NULL DEFAULT 0 CHECK (timeout_minutes BETWEEN 0 AND 40320),
  block_pqp_invites   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_automod_rules_server
  ON automod_rules (server_id, created_at);

-- Dev databases created from the first draft of the table above, before the
-- two actions existed. Production never had the draft.
ALTER TABLE automod_rules ADD COLUMN IF NOT EXISTS alert_channel_id UUID REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE automod_rules ADD COLUMN IF NOT EXISTS timeout_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automod_rules DROP COLUMN IF EXISTS report_hits;
-- The pqp half of the invite rule came a day after the Discord half.
ALTER TABLE automod_rules ADD COLUMN IF NOT EXISTS block_pqp_invites BOOLEAN NOT NULL DEFAULT FALSE;

-- WHEN #MOD-LOG WAS LAST TOLD ABOUT THIS AUTHOR, so two API machines do not
-- both tell it.
--
-- `services/automod.ts` rate limits its alert post to one per author per
-- server per ten seconds, and that window used to live in a `Map` in one
-- process. With two `pqp-api` machines behind one hostname the same author's
-- next blocked message lands on whichever machine the proxy picks, and a map
-- the other machine cannot see says "nobody has alerted about them": the same
-- embed is posted twice, and a flood gets one copy per machine per window.
--
-- One row per (server, author) that has ever tripped a rule with an alert
-- channel, reused by every later hit, so the table is bounded by that pair
-- count rather than by traffic and needs no sweep of its own; both FKs cascade,
-- so deleting the server or the account takes the row with it.
--
-- The claim is a conditional UPSERT whose `rowCount` is the verdict (see
-- `claimAlertWindow`): Postgres serialises two machines racing for the same
-- pair, so exactly one of them can win the window.
CREATE TABLE IF NOT EXISTS automod_alert_cooldowns (
  server_id     UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  author_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_alert_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, author_id)
);

-- The built-in text filter ("baseline", packages/shared/src/automod-baseline.ts)
-- is ON for every server by default and has no row here. A server's owner who
-- switches it off in AutoMod settings writes one row with `disabled = TRUE`;
-- switching it back on deletes it, so an absent row always means "follows the
-- instance default" and no existing server is touched by this table. Its own
-- table rather than a column on `servers`, so adding it does not take the
-- ACCESS EXCLUSIVE lock on a table every request reads.
CREATE TABLE IF NOT EXISTS server_text_filter_settings (
  server_id  UUID PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  disabled   BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Watch party live streaming, per server, as DATA rather than configuration.
--
-- `LIVE_HLS_SERVER_ALLOWLIST` is a Fly environment variable, so widening it
-- meant a deploy, which restarts `pqp-api` and closes every WebSocket, and
-- nothing anywhere showed which servers were on it. This column is the same
-- decision written down where an operator can change it from the dashboard
-- with no deploy and no restart, exactly the way `is_community` /
-- `is_community_listed` already work.
--
-- THREE STATES, and the third one is the point:
--
--   TRUE   the operator turned it on for this server
--   FALSE  the operator turned it OFF for this server, and that beats the
--          environment variable, which is what gives a running event a kill
--          switch that does not need a deploy
--   NULL   nobody has decided; fall back to `LIVE_HLS_SERVER_ALLOWLIST`
--          (on the list = on; the variable unset or empty = every server)
--
-- So the deploy that carries this column changes nothing: every row is NULL
-- and every answer is the one the environment already gave. A self-host with
-- no dashboard never touches it and keeps the variable it always had.
--
-- `LIVE_HLS_ENABLED` is untouched and stays the master switch: with it off,
-- or without the dedicated bucket, this column cannot turn anything on. See
-- `resolveLiveHlsForServer` in server/src/voice/hls-egress.ts.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS live_hls_enabled BOOLEAN;

-- ---------------------------------------------------------------------------
-- O recado: the line a person writes under their own name
-- ---------------------------------------------------------------------------
--
-- MSN's "personal message". One short string the account wrote about itself,
-- drawn under the display name in the member list, on the profile card, and in
-- the DM list.
--
-- WHY A COLUMN ON `users` AND NOT `user_preferences.settings`. The manual
-- status (online / dnd / invisible) lives in the preference JSON because it is
-- a setting the OWNER reads back, and the one process that needs it fast keeps
-- its own copy in memory. A recado is the opposite: it is read by everybody
-- EXCEPT the owner, and it is read in bulk, once per row of every member list
-- anyone opens. That is a join, so it has to be a column on the row the join
-- already lands on. Putting it in the preference blob would turn one member
-- list into a second query over a JSON document for every member in it.
--
-- NULL IS THE COMMON VALUE and it means "this person has not written one".
-- Empty string is deliberately not reachable: the API normalises whitespace and
-- stores NULL for the empty result, so there is exactly one way for a row to
-- say "nothing here" and the clients have one thing to test.
ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_status TEXT;

-- The shape, duplicated from `CUSTOM_STATUS_MAX_LENGTH` and the character rule
-- in @pqp/shared on purpose, same argument as the handle CHECK above: the
-- schema is the last line of defence for a value the API is supposed to have
-- validated, and a constraint that only says "some text" defends nothing.
-- `custom-status.test.ts` pins the 80 here against the constant so the two
-- cannot drift silently.
--
-- `[:cntrl:]` covers the newline, which is the one that matters for layout: a
-- recado is drawn on a single line that must never wrap, so a stored newline
-- would be a value no surface can render honestly.
--
-- `char_length` counts CHARACTERS in a UTF-8 database, so an emoji costs one,
-- which is the same thing `customStatusLength` counts in TypeScript. Had this
-- been `octet_length` the two would disagree by a factor of four on exactly the
-- content this field is for.
--
-- ADD only if missing. DROP+ADD revalidates every row and takes a strong lock
-- on `users` — too expensive to pay on every API boot for a CHECK that does
-- not change. Two machines racing the first add can both see it missing; the
-- loser hits duplicate_object and that is the only error this swallows.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'users_custom_status_shape'
       AND conrelid = 'users'::regclass
  ) THEN
    RETURN;
  END IF;
  ALTER TABLE users
    ADD CONSTRAINT users_custom_status_shape
    CHECK (
      custom_status IS NULL
      OR (
        char_length(custom_status) <= 80
        AND custom_status ~ '^[^[:cntrl:]]*$'
      )
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;


-- ---------------------------------------------------------------------------
-- ACTIVATION FUNNEL (services/activation.ts, docs/MONITORING.md)
--
-- One row per account, one nullable TIMESTAMPTZ per funnel step, each stamped
-- the FIRST time that step happens for the account and never overwritten. It
-- is the durable, authoritative record behind the operator dashboard's
-- activation funnel and the Grafana `pqp API activation` dashboard: signup ->
-- age gate -> handle -> first server/community join -> first message -> first
-- voice join -> first watch party, read as a cohort by `signup_at`.
--
-- WHY A SEPARATE TABLE AND NOT COLUMNS ON `users`. Three reasons, all the same
-- one: this is write-once telemetry, not account state. `users` is on the hot
-- read path of every request and every member list; these seven columns are
-- read only by the metrics snapshot (a handful of times a minute) and written
-- once per step per lifetime. Keeping them off `users` keeps that row narrow,
-- lets the funnel be dropped or reshaped without a lock on the busiest table,
-- and puts the whole funnel in one place a future product-analytics sink
-- (PostHog) can be pointed at without hunting columns across `users`.
--
-- IDEMPOTENCE lives in `recordActivationStep`: every stamp is an
-- INSERT ... ON CONFLICT (user_id) DO UPDATE SET col = COALESCE(col, now()),
-- so the earliest timestamp wins and a second call is a no-op. The row exists
-- only for genuine human accounts, because the only writer is that function
-- and it is called only from the human fire sites (a signup through Clerk, a
-- WS message, a voice join); characters and webhooks never reach it, so the
-- funnel needs no is_character / is_webhook filter to stay honest.
--
-- ON DELETE CASCADE: an account's deletion takes its funnel row with it, the
-- same as every other per-user table. The funnel is aggregate-only downstream
-- (counts, never a person), so nothing depends on a row outliving its account.
CREATE TABLE IF NOT EXISTS user_activation (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Clerk/user creation (services/users.ts insertNewUser). The cohort key:
  -- every window below is "accounts whose signup_at falls in the last N days".
  signup_at TIMESTAMPTZ,
  -- POST /api/me/age-check, stamped only on a PASS (an underage declaration is
  -- blocked from the product and drops out of the funnel here on purpose).
  age_gate_at TIMESTAMPTZ,
  -- A public handle claimed via PATCH /api/me (services/profiles.ts claimHandle).
  handle_at TIMESTAMPTZ,
  -- First membership in ANY server or community: an invite redeem, an SSO join,
  -- a community/default-community join, or creating one's own server.
  first_join_at TIMESTAMPTZ,
  -- First human message ever sent (ws/chat.ts). TRUE first, not first in a window.
  first_message_at TIMESTAMPTZ,
  -- First voice room join ever (ws/voice.ts).
  first_voice_at TIMESTAMPTZ,
  -- First watch party HOSTED (createWatchParty). Watching was considered and
  -- rejected as the signal: the live-view path (stampViewerStream) is called
  -- many times per viewer per session, a bad place for a stamp; hosting is the
  -- one discrete, low-frequency, unambiguous action. See docs/MONITORING.md.
  first_watch_party_at TIMESTAMPTZ
);

-- The funnel is read as a cohort by signup date, so the window scan lands on an
-- index rather than the whole table. Partial: a row with a NULL signup_at is a
-- step stamped for an account whose signup was never recorded (not expected in
-- practice) and is never part of a cohort, so it does not belong in the index.
CREATE INDEX IF NOT EXISTS idx_user_activation_signup
  ON user_activation (signup_at)
  WHERE signup_at IS NOT NULL;

-- WATCH PARTY VIEWER COUNTS (`voice/hls-viewer-counts.ts`). A broadcast is
-- keyed the way the history dialog groups one: channel plus the session's
-- `started_at` in epoch milliseconds (the ladder writes one `hls_sessions` row
-- per rung, all sharing that instant). Written by each API process at most
-- once a minute per broadcast, from an in-memory presence map fed by viewer
-- heartbeats, never per playlist poll.
--
-- One row per person who watched, so two API machines can take the union of
-- who they each saw. The user id never leaves the server: every reader counts
-- rows. Pruned a day after the person was last seen.
CREATE TABLE IF NOT EXISTS hls_session_viewers (
  channel_id     UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_at_ms  BIGINT NOT NULL,
  user_id        UUID NOT NULL,
  first_seen_at  TIMESTAMPTZ NOT NULL,
  last_seen_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (channel_id, started_at_ms, user_id)
);

CREATE INDEX IF NOT EXISTS idx_hls_session_viewers_last_seen
  ON hls_session_viewers (last_seen_at);

-- The flush's "who was present at this instant" reads a range of
-- `last_seen_at` inside one broadcast, never the whole audience.
CREATE INDEX IF NOT EXISTS idx_hls_session_viewers_recent
  ON hls_session_viewers (channel_id, started_at_ms, last_seen_at);

-- Concurrent viewers per wall-clock minute. Each machine's flush writes the
-- count it read and the higher reading wins, so two machines never add up.
CREATE TABLE IF NOT EXISTS hls_session_viewer_minutes (
  channel_id     UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_at_ms  BIGINT NOT NULL,
  minute         TIMESTAMPTZ NOT NULL,
  viewers        INTEGER NOT NULL,
  PRIMARY KEY (channel_id, started_at_ms, minute)
);

-- The two numbers the history dialog shows. Kept here rather than as columns
-- on `hls_sessions` because a broadcast is several of those rows. Both only
-- ever go up (GREATEST), so a pruned viewer row never shrinks them.
CREATE TABLE IF NOT EXISTS hls_session_viewer_stats (
  channel_id     UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_at_ms  BIGINT NOT NULL,
  peak_viewers   INTEGER NOT NULL DEFAULT 0,
  peak_at        TIMESTAMPTZ,
  unique_viewers INTEGER NOT NULL DEFAULT 0,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (channel_id, started_at_ms)
);

CREATE INDEX IF NOT EXISTS idx_hls_session_viewer_stats_updated
  ON hls_session_viewer_stats (updated_at);

-- Where an account was last seen, for picking a voice room's SFU region
-- (`server/src/voice/region-audience.ts`). The two-letter CF-IPCountry of
-- the WebSocket upgrade and nothing finer: never an IP, never a city. Written
-- at WS auth, throttled, and only when LIVEKIT_REGIONS is set, so a
-- self-host without regions leaves both NULL forever. Read by aggregating a
-- server's members, never shown to anybody.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_country TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_country_at TIMESTAMPTZ;

-- Low latency per server, the same tri-state as `live_hls_enabled` directly
-- above and read the same way (`liveHlsLLServerOverride` in
-- `voice/hls-remux.ts`): TRUE on, FALSE off even when
-- `LIVE_HLS_LL_ALLOWLIST` names the server, NULL falls back to that variable
-- exactly as before the column existed. `LIVE_HLS_LL` and the edge playlist
-- front stay the master switches above all three. Every existing row is NULL,
-- so adding it changes nothing. See `docs/WATCH_PARTY.md` §"Low latency is a
-- click too".
ALTER TABLE servers ADD COLUMN IF NOT EXISTS live_hls_ll_enabled BOOLEAN;

-- The watch party waitlist (`docs/WATCH_PARTY.md` §"The waitlist"). One row
-- per person per server; `kind` says whether that person may manage the
-- server's channels (`request`, what the operator acts on) or is a member
-- saying they would watch (`interest`, counted only). `server_id` is NULL for
-- somebody who signed up from the public page with no server to ask for yet.
-- Approved by hand: the operator's "Ativar" on the dashboard sets
-- `servers.live_hls_enabled` and every waiting row of that server with it.
-- `seen_at` is when the person dismissed the "liberado" card, which is what
-- lets somebody offline at the moment of approval still hear about it.
CREATE TABLE IF NOT EXISTS watch_party_waitlist (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id       UUID REFERENCES servers(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('request', 'interest')),
  audience_bucket TEXT CHECK (audience_bucket IN
                    ('under-20', '20-50', '50-150', '150-500', '500-plus')),
  note            TEXT CHECK (char_length(note) <= 140),
  twitch_or_kick  TEXT CHECK (char_length(twitch_or_kick) <= 64),
  status          TEXT NOT NULL DEFAULT 'waiting'
                    CHECK (status IN ('waiting', 'approved', 'declined')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at      TIMESTAMPTZ,
  seen_at         TIMESTAMPTZ,
  CHECK (server_id IS NOT NULL OR kind = 'interest')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_party_waitlist_server_user
  ON watch_party_waitlist (server_id, user_id)
  WHERE server_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_party_waitlist_serverless_user
  ON watch_party_waitlist (user_id)
  WHERE server_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_watch_party_waitlist_status
  ON watch_party_waitlist (status, created_at);

CREATE INDEX IF NOT EXISTS idx_watch_party_waitlist_user
  ON watch_party_waitlist (user_id);

-- Which campaign page sent the row, when one did: `streamers` is the button on
-- `pqp.gg/streamers`. NULL is every other door (the sidebar teaser, the
-- `/watch-party` page), which is every row written before this column. Shown
-- on the dashboard as a tag; the API accepts only the names in
-- `WATCH_PARTY_WAITLIST_SOURCES` and keeps an existing value when an edit
-- sends none.
ALTER TABLE watch_party_waitlist ADD COLUMN IF NOT EXISTS source TEXT
  CHECK (source ~ '^[a-z0-9-]{1,32}$');

-- The dashboard's newest campaign rows with no server
-- (`serverlessCampaign`, at most 20), read on every load of the list: walked
-- newest first and stopped at the limit, instead of sorting every match.
CREATE INDEX IF NOT EXISTS idx_watch_party_waitlist_serverless_campaign
  ON watch_party_waitlist (created_at DESC)
  WHERE server_id IS NULL AND source IS NOT NULL;

-- The Jam beta list (`docs/JAM_BETA.md`, flag `jam_teaser`): one row per
-- account, written by `POST /api/jam-beta`, read by the operator at
-- `GET /api/admin/jam-beta`. `kind` is decided by the server from the
-- caller's permissions: `request` names a server the person owns or manages,
-- `interest` is everybody else. `instruments` is what the person plays, with
-- `listen` ("não toco, quero ouvir") standing alone. A server that is deleted
-- leaves the row, with the server gone (the answer about the person stays).
-- `ref` is the short tag the link carried (`jam-teaser`, `clip-teaser`).
CREATE TABLE IF NOT EXISTS jam_beta_signups (
  user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('request', 'interest')),
  instruments TEXT[] NOT NULL
                CHECK (cardinality(instruments) BETWEEN 1 AND 7
                       AND instruments <@ ARRAY['guitar', 'bass', 'drums',
                         'vocals', 'keys', 'other', 'listen']::text[]),
  server_id   UUID REFERENCES servers(id) ON DELETE SET NULL,
  ref         TEXT CHECK (ref ~ '^[a-z0-9_-]{1,32}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (server_id IS NULL OR kind = 'request')
);

-- "A Jam chegou no {servidor}" (`services/jam-beta-approval.ts`, docs/JAM_BETA.md
-- "Telling the owner"). `approved_at`: an operator write left jam_channels on for
-- the request's server. `notified_at`: the one claim that sends the notice, taken
-- by a single UPDATE so two API machines yield one notice per row, ever; it stays
-- NULL while `jam_beta_notice` is off for the server, so turning that on later is
-- what tells them. `seen_at`: the person answered the durable card. All NULL for
-- every row that exists today: nothing fires on deploy, a re-save of the override
-- is what approves and notifies.
ALTER TABLE jam_beta_signups ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE jam_beta_signups ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
ALTER TABLE jam_beta_signups ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_jam_beta_signups_created
  ON jam_beta_signups (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_jam_beta_signups_server
  ON jam_beta_signups (server_id) WHERE server_id IS NOT NULL;

-- The Jam funnel (`docs/JAM_BETA.md`, "Where people stop"; runtime flag
-- `jam_funnel_events`, default off): one row per step of the closed beta, so the
-- operator can see where people stop. NO FREE TEXT: `name` is one of a fixed list
-- (`packages/shared/src/jam-funnel.ts`, validated in the service so adding a step
-- is not a schema change; the CHECK only keeps it a short slug) and `props` holds
-- only the enumerated keys of `jamFunnelPropsSchema`, never a title, a message, an
-- IP or a user agent. `user_id` and `server_id` go NULL when the account or the
-- server is deleted: the count outlives them, the person does not. `dedupe` is set
-- only on the `*_shown` events (name, surface and UTC day) and unique per account,
-- so a card painted fifty times is one row a day, kept by the database and not
-- by the client. Pruned at 90 days by the daily `jam-funnel` job (`jobs.ts`).
CREATE TABLE IF NOT EXISTS jam_funnel_events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  server_id  UUID REFERENCES servers(id) ON DELETE SET NULL,
  name       TEXT NOT NULL CHECK (name ~ '^[a-z_]{1,40}$'),
  props      JSONB NOT NULL DEFAULT '{}'::jsonb
               CHECK (jsonb_typeof(props) = 'object' AND pg_column_size(props) <= 512),
  dedupe     TEXT CHECK (dedupe IS NULL OR length(dedupe) <= 100)
);

CREATE INDEX IF NOT EXISTS idx_jam_funnel_events_created
  ON jam_funnel_events (created_at);
CREATE INDEX IF NOT EXISTS idx_jam_funnel_events_name
  ON jam_funnel_events (name, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jam_funnel_events_dedupe
  ON jam_funnel_events (user_id, dedupe) WHERE dedupe IS NOT NULL;
-- The ON DELETE SET NULL probes: an account or a server delete finds its rows.
CREATE INDEX IF NOT EXISTS idx_jam_funnel_events_user
  ON jam_funnel_events (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jam_funnel_events_server
  ON jam_funnel_events (server_id) WHERE server_id IS NOT NULL;

-- Runtime feature flags (`server/src/lib/flags.ts`, `docs/FEATURE_FLAGS.md`).
-- A flag is only a row here once an operator has decided something about it:
-- no row, or `enabled` NULL, means "follow the environment variable, then the
-- code default", which is exactly how the switch behaved before this table
-- existed. So a self-host that never opens the dashboard never has a row and
-- never notices. `updated_by` is the moderator's own id, NULL for the
-- dashboard's machine token (the same convention as `audit_log.actor_id`).
-- `key` is not constrained here on purpose: the registry in flags.ts is the
-- list of flags, and the write path refuses a key it does not know, while a
-- row left behind by a flag since removed from the code is simply ignored.
CREATE TABLE IF NOT EXISTS feature_flags (
  key        TEXT PRIMARY KEY,
  enabled    BOOLEAN,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

-- One server's decision about one flag, above the global row. Only for flags
-- the registry marks `perServer`. Clearing an override deletes its row.
CREATE TABLE IF NOT EXISTS feature_flag_overrides (
  key        TEXT NOT NULL,
  server_id  UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  enabled    BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (key, server_id)
);

-- Who flipped what, and when. Its own table because `audit_log` is
-- server-scoped (`server_id` NOT NULL) and a global flip belongs to no server.
-- `server_id` carries no foreign key so the trail outlives a deleted server;
-- `previous` / `next` NULL mean "no decision" (the environment default).
CREATE TABLE IF NOT EXISTS feature_flag_audit (
  id         BIGSERIAL PRIMARY KEY,
  key        TEXT NOT NULL,
  server_id  UUID,
  previous   BOOLEAN,
  next       BOOLEAN,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('dashboard', 'moderator')),
  actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feature_flag_audit_created
  ON feature_flag_audit (created_at DESC);

-- Which days each account opened the app. One row per (account, São Paulo
-- day), written when a WebSocket authenticates, so somebody who only reads,
-- only talks in voice or only watches a party counts as active. Before this
-- table a message was the only per-person activity the database kept, and
-- every retention number on the dashboard undercounted by everyone who never
-- posts.
--
-- Counts only ever leave the server (`services/user-activity.ts`); no id is
-- in any report. Kept for as long as the account exists: the cascade is what
-- removes it with an art. 18 deletion. About 16 bytes a row, so a year of
-- 5,000 daily actives is a few tens of megabytes.
CREATE TABLE IF NOT EXISTS user_activity_days (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     DATE NOT NULL,
  PRIMARY KEY (user_id, day)
);

CREATE INDEX IF NOT EXISTS idx_user_activity_days_day
  ON user_activity_days (day);

-- Which app an account last connected from, for support ("I can't hear",
-- "my share has no sound"). One row per (account, platform), so a person on
-- the web and on a phone has two. Written when a WebSocket authenticates,
-- batched once a minute, from the connection's user agent REDUCED to families
-- at the door: platform (web / desktop / ios / android), our app version where
-- the client says it, the OS family and the browser family. No user agent
-- string, no IP, no device model, no browser version is ever stored.
--
-- Readable only by instance moderators and the operator token
-- (`services/client-platforms.ts`); never on a profile, never to a member.
-- Rows not seen for 90 days are deleted by a daily job, and the cascade
-- removes the rest with an art. 18 account deletion. A few dozen bytes a row.
CREATE TABLE IF NOT EXISTS user_client_platforms (
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform       TEXT NOT NULL,
  app_version    TEXT,
  os_family      TEXT,
  browser_family TEXT,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_user_client_platforms_last_seen
  ON user_client_platforms (last_seen_at);

-- Per person, per São Paulo day: what the Retrospectiva needs and nothing
-- else kept. Counts only. No room, no channel, no other person: who was in a
-- call with whom is never recorded. `voice_seconds` and `share_seconds` come
-- from a one-minute sampler over live seats in rooms of two or more people
-- (services/user-stats.ts); `voice_sampled_at` is the time of the last
-- sample that added a minute, and a sample inside 45 seconds of it, or older
-- than it, adds nothing: two samplers, a retried statement that had in fact
-- committed, or a late sample add that minute once. `music_queued` counts tracks this
-- person put in a call's queue. Starts the day it shipped: nothing before it
-- can be rebuilt. Kept for as long as the account exists; the cascade removes
-- it with an art. 18 deletion. Runtime flag `user_stats` stops new writes.
CREATE TABLE IF NOT EXISTS user_daily_stats (
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day              DATE NOT NULL,
  voice_seconds    INTEGER NOT NULL DEFAULT 0,
  share_seconds    INTEGER NOT NULL DEFAULT 0,
  music_queued     INTEGER NOT NULL DEFAULT 0,
  voice_sampled_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, day)
);
-- Of `voice_seconds`, the minutes a seat's microphone was live (neither muted
-- nor deafened), and of `share_seconds` the minutes with no live microphone
-- anywhere. Counts only, same sampler, same minute. Starts the day it ships.
ALTER TABLE user_daily_stats ADD COLUMN IF NOT EXISTS open_mic_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_daily_stats ADD COLUMN IF NOT EXISTS share_muted_seconds INTEGER NOT NULL DEFAULT 0;

-- Which watch parties a person watched. Copied from `hls_session_viewers`
-- before its 24h prune, one row per party (`started_at_ms` survives an
-- in-place transcode restart, so one show is one row). `channel_id` carries no
-- foreign key on purpose: deleting a channel must not erase a person's own
-- history of having watched something in it. Same retention and cascade as
-- `user_daily_stats`.
CREATE TABLE IF NOT EXISTS user_watch_parties (
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id    UUID NOT NULL,
  started_at_ms BIGINT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, channel_id, started_at_ms)
);

-- The Retrospectiva (`services/year-recap.ts`, docs/plans/RETROSPECTIVA.md).
--
-- A row with `opted_in_at` NULL means this person has it off: no recap is made
-- or shown, and `services/user-stats.ts` adds nothing more to the two tables
-- above. Turning it back on dates the row instead of deleting it, because the
-- counters write late (a watch party is copied up to a day after it): what
-- happened in between must still be left out. Its own table, not a column on
-- `users`: an ALTER there takes ACCESS EXCLUSIVE on the busiest table in the
-- product (pitfall 22), and almost nobody has a row.
CREATE TABLE IF NOT EXISTS year_recap_opt_outs (
  user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  opted_out_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opted_in_at  TIMESTAMPTZ
);

-- What a person is compared with, once per finished year: the call time and
-- the tracks queued that only one person in ten passes, and the first day this
-- instance kept each kind of record. Written once and never moved, so two
-- people who open their tapes a week apart are judged by the same numbers.
-- Aggregates only, no person in it.
CREATE TABLE IF NOT EXISTS year_recap_baselines (
  year              INTEGER PRIMARY KEY,
  call_seconds_p90  INTEGER,
  tracks_queued_p90 INTEGER,
  stats_since       DATE,
  parties_since     DATE,
  activity_since    DATE,
  computed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One person's finished year. Saved the first time they open it after the year
-- has ended, because a genre that changes after it was shared is a broken
-- souvenir: retention keeps deleting messages in January too. `data` holds
-- numbers and ids only, never a name, a title or a word anybody wrote; those
-- are read again on every open, so what was deleted, renamed, blocked or left
-- since does not come back. The genre is worked out from these numbers on every
-- open too. `version` is `YEAR_RECAP_VERSION`: a row from an older one is
-- counted again.
CREATE TABLE IF NOT EXISTS year_recaps (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year        INTEGER NOT NULL,
  version     INTEGER NOT NULL,
  data        JSONB NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, year)
);

-- Who watched a party, by coarse class only. `device_class` is one of
-- phone / tablet / desktop as the viewer's own browser judged it from screen
-- size and pointer type (no user agent is read or stored); NULL for a client
-- that predates it. `detail` is foreground / background milliseconds as
-- CUMULATIVE per-process totals, `{"<instance>:<firstSeenMs>": {"v": ms, "h": ms}}`:
-- a flush SETS its own key instead of adding to a running sum, so a retried
-- statement (a timeout that had in fact committed) writes the same value
-- twice and counts once, and two API machines each own a key so their beats
-- still add up. The row is already pruned a day after the last sighting, and
-- every reader aggregates (`hlsViewerAudience` in voice/hls-viewer-counts.ts).
-- Additive, constant defaults, safe on a live table.
ALTER TABLE hls_session_viewers ADD COLUMN IF NOT EXISTS device_class TEXT
  CHECK (device_class IN ('phone', 'tablet', 'desktop'));
ALTER TABLE hls_session_viewers ADD COLUMN IF NOT EXISTS detail JSONB NOT NULL DEFAULT '{}'::jsonb;

-- WHO IS WATCHING RIGHT NOW, one row per API process per broadcast. Each
-- process rewrites its own row every ~10 s with the accounts IT saw within the
-- heartbeat tolerance (`hls-viewer-counts.ts`, `publishPresence`), so a reader
-- gets a count that is both fresh and deduplicated across machines:
-- `hls_session_viewers` is flushed once a minute and is up to a flush behind,
-- far too stale for a number somebody is looking at. A row ten seconds old is
-- the whole point; readers ignore anything older than ~25 s, so a machine that
-- died takes its viewers out of the count by itself. One upsert per process per
-- broadcast per interval (HOT: no indexed column changes), never per poll.
CREATE TABLE IF NOT EXISTS hls_session_presence (
  channel_id     UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  started_at_ms  BIGINT NOT NULL,
  instance_id    TEXT NOT NULL,
  user_ids       UUID[] NOT NULL DEFAULT '{}',
  sampled_at     TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (channel_id, started_at_ms, instance_id)
);

-- Soundboard clips for a server. Play clicks are not rows: a play is a
-- socket frame. SOUNDBOARD_MAX_SOUNDS (6) is the hard cap, enforced again in
-- the claim transaction.
CREATE TABLE IF NOT EXISTS soundboard_sounds (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id    UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  emoji        TEXT NOT NULL,
  storage_key  TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes        INTEGER NOT NULL,
  duration_ms  INTEGER NOT NULL,
  volume       REAL NOT NULL DEFAULT 1,
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT soundboard_sounds_name_len CHECK (char_length(name) BETWEEN 2 AND 24),
  CONSTRAINT soundboard_sounds_volume CHECK (volume >= 0 AND volume <= 1),
  CONSTRAINT soundboard_sounds_duration CHECK (duration_ms > 0 AND duration_ms <= 5200),
  CONSTRAINT soundboard_sounds_bytes CHECK (bytes > 0 AND bytes <= 524288)
);

CREATE INDEX IF NOT EXISTS idx_soundboard_sounds_server
  ON soundboard_sounds (server_id, created_at);

-- A signed upload nobody has claimed yet. Durable and shared, so the cap of
-- 24 holds across both API machines and a deploy cannot lose the record of an
-- object that still has to be swept. The claim deletes its row in the same
-- transaction that inserts the sound. A cleanup leases the row (cleanup_until),
-- deletes the object, and only then deletes the row, so exactly one of them
-- owns a file at a time and a failed or interrupted cleanup is retried.
CREATE TABLE IF NOT EXISTS soundboard_pending_uploads (
  storage_key TEXT PRIMARY KEY,
  server_id   UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  -- Set while a cleanup holds the file: the object is being deleted, so a
  -- claim must not take the ticket. A cleanup that dies or fails simply lets
  -- the lease lapse and the ticket becomes sweepable again.
  cleanup_until TIMESTAMPTZ
);

-- An earlier revision of this table (this feature's own branch, never on
-- main) had no lease column; add it where the table already exists. Every
-- revision had expires_at, so it needs no migration.
ALTER TABLE soundboard_pending_uploads
  ADD COLUMN IF NOT EXISTS cleanup_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_soundboard_pending_uploads_server
  ON soundboard_pending_uploads (server_id);
CREATE INDEX IF NOT EXISTS idx_soundboard_pending_uploads_expiry
  ON soundboard_pending_uploads (expires_at);

-- One object, one row. An earlier revision of this table could claim the
-- same key twice. Drop the later row before the unique index, or a database
-- that already has those rows fails to boot. The kept row still points at
-- the file, so the object stays.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'soundboard_storage_key_unique_2026_10'
  ) THEN
    RETURN;
  END IF;

  DELETE FROM soundboard_sounds AS extra
   USING soundboard_sounds AS kept
   WHERE extra.storage_key = kept.storage_key
     AND (extra.created_at, extra.id) > (kept.created_at, kept.id);

  CREATE UNIQUE INDEX IF NOT EXISTS soundboard_sounds_storage_key
    ON soundboard_sounds (storage_key);

  INSERT INTO data_migrations (name) VALUES ('soundboard_storage_key_unique_2026_10');
END $$;

-- USE_SOUNDBOARD (bit 26 = 67108864) onto @everyone, so a channel overwrite
-- is what turns the board off. MANAGE_SOUNDBOARD (bit 27 = 134217728) onto
-- manager and admin. Owner already resolves to every bit in application
-- code. One-shot, like manage_music_bit_2026_09.
--
-- Named `_b`: the branch first used bits 25 and 26, and main gave bit 25 to
-- POST_STORIES. A database that ran the first version (a dev box) granted
-- those old numbers, which mean stories and play now, both harmless; this
-- name runs the grant again with the right numbers.
DO $$
DECLARE
  use_soundboard CONSTANT BIGINT := 67108864;
  manage_soundboard CONSTANT BIGINT := 134217728;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'soundboard_bits_2026_10b'
  ) THEN
    RETURN;
  END IF;

  WITH changed AS (
    UPDATE roles
       SET permissions = permissions | use_soundboard
     WHERE is_everyone
       AND (permissions & use_soundboard) = 0
    RETURNING server_id
  ),
  staff AS (
    UPDATE roles
       SET permissions = permissions | use_soundboard | manage_soundboard
     WHERE system_key IN ('manager', 'admin')
       AND (permissions & manage_soundboard) = 0
    RETURNING server_id
  )
  UPDATE servers
     SET permissions_version = permissions_version + 1
   WHERE id IN (
     SELECT server_id FROM changed
     UNION
     SELECT server_id FROM staff
   );

  INSERT INTO data_migrations (name) VALUES ('soundboard_bits_2026_10b');
END $$;

-- USE_APPS (bit 29 = 536870912): start an app in a channel (the apps
-- platform, behind the per-server `apps` flag; docs/APPS.md). One-shot, like
-- soundboard_bits_2026_10b. It goes onto @everyone of servers that are NOT
-- communities (a community only gets it when its owner grants it, so the bit
-- is deliberately absent from PERMISSION_DEFAULT_EVERYONE and P2-A adds it at
-- creation of a non-community server), and onto the manager, admin and
-- moderator system roles everywhere. Owner already resolves to every bit in
-- application code. Every server touched gets its permissions_version bumped
-- so cached resolutions drop. The bit does nothing while `apps` is off.
DO $$
DECLARE
  use_apps CONSTANT BIGINT := 536870912;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'use_apps_bit_2026_10'
  ) THEN
    RETURN;
  END IF;

  WITH changed AS (
    UPDATE roles r
       SET permissions = r.permissions | use_apps
      FROM servers s
     WHERE r.server_id = s.id
       AND r.is_everyone
       AND NOT COALESCE(s.is_community, FALSE)
       AND (r.permissions & use_apps) = 0
    RETURNING r.server_id
  ),
  staff AS (
    UPDATE roles
       SET permissions = permissions | use_apps
     WHERE system_key IN ('manager', 'admin', 'moderator')
       AND (permissions & use_apps) = 0
    RETURNING server_id
  )
  UPDATE servers
     SET permissions_version = permissions_version + 1
   WHERE id IN (
     SELECT server_id FROM changed
     UNION
     SELECT server_id FROM staff
   );

  INSERT INTO data_migrations (name) VALUES ('use_apps_bit_2026_10');
END $$;
-- THE ONE ROW THAT MAKES A START-OF-STREAM NOTICE HAPPEN ONCE. One row per
-- channel: when a share has been stable long enough, every API machine that saw
-- it races one upsert on this row, and only the one that finds
-- `last_notified_at` older than the 30 minute cooldown wins and tells people
-- (`services/stream-alerts.ts`). The row is the arbiter, not an optimisation:
-- two machines can both see one share when its sharer reconnects to the other
-- inside the debounce window. Rows older than a day are deleted by the next
-- winning claim (one tiny delete per notice, never a batch job): a row past its
-- cooldown is only a reminder of when, and the upsert overwrites it anyway.
CREATE TABLE IF NOT EXISTS stream_alert_channels (
  channel_id       UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  last_notified_at TIMESTAMPTZ NOT NULL,
  -- What the notice was for (a watch party's session id), so a broadcast that
  -- repeats while a party stays live can never claim a second time after the
  -- cooldown has passed. NULL for a plain share, where the cooldown is the rule.
  start_key        TEXT
);

-- forum channels
--
-- A FORUM IS A CHANNEL THAT HOLDS POSTS, AND A POST IS A THREAD. The forum row
-- is `type = 'forum'` and never carries a message. Each post is a `channels`
-- row with `type = 'thread'`, `parent_id` = the forum, and
-- `thread_root_message_id` NULL (it grew out of no message; the CHECK
-- `channels_thread_root_check` already allows that). Visibility, overwrites,
-- slow mode, read cursors, mentions, search, retention and reports therefore
-- cover posts by construction. The side tables below carry only what a chat
-- thread does not need. The wire contract and every rule these tables serve
-- are in packages/shared/src/forums.ts; the plan is docs/plans/FORUM_CHANNELS.md.
--
-- Pitfall 22: nothing here adds a column to an existing table. The only
-- statement that touches one is the type CHECK below, and every table is new,
-- so CREATE TABLE takes its FK locks on the first run only. Every forum table
-- is here, including the ones only later work reads (follows, settings,
-- webhook settings), so the feature costs exactly one hash-changing deploy.

-- The type CHECK, for the fourth time in this file, and the first time it is
-- written so it cannot be silently skipped.
--
-- The three older blocks above end in `EXCEPTION WHEN others THEN NULL`. That
-- is how they survive rows of a type they predate (their ADD fails and rolls
-- back, the newer constraint stays), but it also swallows a `lock_timeout`
-- (55P03) or a deadlock (40P01): the boot run under `initDb`'s 2 s lock bound
-- would then record the hash with a constraint that still lacks the newest
-- type, and no retry would ever come, because nothing failed. For 'forum'
-- that is "every forum create is a CHECK violation until the next schema
-- change". So this block:
--
--  - does nothing (and takes no lock) when the constraint already allows
--    'forum';
--  - otherwise DROPs and ADDs, and lets every error out, so a lock timeout or
--    a deadlock fails the whole run, `initDb` rolls back and retries;
--  - catches exactly one error, `check_violation`: rows of a type this list
--    does not know, which only happens when a NEWER schema added one and this
--    image is a rollback. The newer constraint stays, as before;
--  - skips the validation scan (`NOT VALID`) when it can prove the scan would
--    find nothing: the constraint it replaces was VALIDATED and allows no
--    type outside this list, so every row already passes this one. That is
--    the normal case (the watch party block above has just validated a
--    subset), and it keeps a full pass over `channels` out of the ACCESS
--    EXCLUSIVE window. New rows and updates are checked either way. Any
--    other starting point (no constraint, an unvalidated one, one with a
--    type this list lacks) validates, which is what makes a rollback image
--    keep a newer constraint instead of replacing it.
--
-- `db-boot-schema.test.ts` runs this block under a held lock and asserts the
-- 55P03 reaches the caller, that a contended boot ends with 'forum' in the
-- constraint, and which of the two ADDs each starting point takes.
DO $$
DECLARE
  covered BOOLEAN;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'channels'::regclass
       AND conname = 'channels_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''forum''%'
  ) THEN
    -- Proof needs the canonical shape every block in this file writes
    -- (`type IN ('a', 'b')`, printed as `type = ANY (ARRAY['a'::text, ...])`)
    -- with nothing but plain literals in the array. A differently written
    -- constraint (`type <> 'x'`, an OR) or a NULL element (a CHECK that
    -- evaluates to NULL passes) could be valid and still let other types in,
    -- so either one validates instead.
    SELECT c.convalidated
           AND pg_get_constraintdef(c.oid)
               ~ '^CHECK \(\(type = ANY \(ARRAY\[''[a-z_]+''::text(, ''[a-z_]+''::text)*\]\)\)\)$'
           AND NOT EXISTS (
             SELECT 1
               FROM regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') AS m(v)
              WHERE m.v[1] NOT IN ('text', 'voice', 'category', 'thread', 'watch_party', 'forum')
           )
      INTO covered
      FROM pg_constraint c
     WHERE c.conrelid = 'channels'::regclass
       AND c.conname = 'channels_type_check';
    BEGIN
      ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
      IF covered THEN
        ALTER TABLE channels
          ADD CONSTRAINT channels_type_check
          CHECK (type IN ('text', 'voice', 'category', 'thread', 'watch_party', 'forum'))
          NOT VALID;
      ELSE
        ALTER TABLE channels
          ADD CONSTRAINT channels_type_check
          CHECK (type IN ('text', 'voice', 'category', 'thread', 'watch_party', 'forum'));
      END IF;
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'channels_type_check left as it was: a row has a channel type this schema does not know (a rollback?)';
    END;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS forum_posts (
  -- The post's own thread channel. Deleting the channel deletes the post.
  channel_id UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  -- Denormalised copy of channels.parent_id, so the list indexes live here.
  -- Posts never move between forums in v1, so the two cannot disagree.
  forum_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  -- SET NULL: the post and its answers outlive the account ("Conta excluída").
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  -- NO FOREIGN KEY, on purpose. A FK into `messages` would add a lookup on
  -- this table to every message delete in the product. A deleted opening
  -- message reads as NULL through the LEFT JOIN in the list query, the same
  -- answer SET NULL would give.
  opening_message_id UUID,
  -- The accepted answer ("Marcar como solução"): a reply in this post. NO
  -- FOREIGN KEY either, for the reason above and one more: a deleted answer
  -- must keep its id, so the post can say "A resposta marcada foi apagada"
  -- instead of silently forgetting it ever had one. SET NULL would erase
  -- exactly that fact.
  resolved_message_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- NULL while the post is a shell waiting for its opening message. Every
  -- read path filters on it; a shell is never listed, and a sweep deletes
  -- shells older than 10 minutes.
  published_at TIMESTAMPTZ,
  -- BUMP semantics, written by the send path with GREATEST (order-free).
  -- Deleting a reply does not un-bump.
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  pinned_at TIMESTAMPTZ,
  locked_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  -- Idempotent create: a retried POST with the same nonce returns the post.
  client_nonce TEXT,
  -- Webhook dedupe: the caller's Idempotency-Key, or a hash of the
  -- normalised title and first link. NULL for posts made by people.
  dedupe_key TEXT
);

-- Created order, and the one index that LEADS with forum_id with no
-- predicate, which is what the ON DELETE CASCADE from a deleted channel uses
-- (every channel delete in the product probes `forum_id = $1`; a partial
-- index cannot answer that). Keyset on (sort key, channel_id) so two posts in
-- the same millisecond page stably.
CREATE INDEX IF NOT EXISTS idx_forum_posts_created
  ON forum_posts (forum_id, created_at DESC, channel_id DESC);
-- Activity order. Partial: shells are never listed.
CREATE INDEX IF NOT EXISTS idx_forum_posts_activity
  ON forum_posts (forum_id, last_activity_at DESC, channel_id DESC)
  WHERE published_at IS NOT NULL;
-- Pinned posts are a handful per forum; read apart from the page.
CREATE INDEX IF NOT EXISTS idx_forum_posts_pinned
  ON forum_posts (forum_id) WHERE pinned_at IS NOT NULL;
-- "Meus posts", and the SET NULL when an account is deleted.
CREATE INDEX IF NOT EXISTS idx_forum_posts_author
  ON forum_posts (author_id, forum_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_forum_posts_nonce
  ON forum_posts (forum_id, author_id, client_nonce)
  WHERE client_nonce IS NOT NULL;
-- The shell sweep.
CREATE INDEX IF NOT EXISTS idx_forum_posts_shells
  ON forum_posts (created_at) WHERE published_at IS NULL;
-- Webhook dedupe lookup inside the window. Not UNIQUE: the rule is "no
-- repeat within N hours", and a unique index would make it "never".
CREATE INDEX IF NOT EXISTS idx_forum_posts_dedupe
  ON forum_posts (forum_id, dedupe_key, created_at DESC)
  WHERE dedupe_key IS NOT NULL;
-- Who marked the accepted answer: "Solução · marcada por {name}". Written
-- with resolved_message_id, cleared with it. NULL on answers marked before
-- this column existed, and the card then names nobody. No foreign key, the
-- same choice as resolved_message_id: a FK into users would put a probe of
-- this table on every account deletion, and a deleted marker simply stops
-- matching the join and reads as nobody.
ALTER TABLE forum_posts ADD COLUMN IF NOT EXISTS resolved_by UUID;

CREATE TABLE IF NOT EXISTS forum_tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  forum_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 20),
  -- One unicode emoji or NULL. No custom emoji in v1.
  emoji TEXT CHECK (emoji IS NULL OR char_length(emoji) <= 16),
  -- "Só staff": only MANAGE_MESSAGES puts it on or takes it off a post.
  moderated BOOLEAN NOT NULL DEFAULT FALSE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Leads with forum_id, so it also serves the cascade from channels.
CREATE UNIQUE INDEX IF NOT EXISTS idx_forum_tags_name
  ON forum_tags (forum_id, lower(name));

-- A tag's picture is an ICON KEY from a curated set (`FORUM_TAG_ICONS` in
-- packages/shared/src/forums.ts); each client draws its own art for it.
-- `emoji` stays for rows that predate icons, imports and old phone builds; a
-- client that knows icons draws the icon and falls back to the emoji.
-- No CHECK on the key on purpose: adding a key to the set must not need a
-- migration, and the PUT validates it.
ALTER TABLE forum_tags ADD COLUMN IF NOT EXISTS icon TEXT
  CHECK (icon IS NULL OR char_length(icon) <= 32);
-- A starter tag ("question", "release"...) shows in each viewer's language
-- while this is set. The PUT clears it when staff rename the tag.
ALTER TABLE forum_tags ADD COLUMN IF NOT EXISTS preset TEXT
  CHECK (preset IS NULL OR char_length(preset) <= 32);

-- One-shot: existing tags get the icon that reads as the emoji they have, and
-- a starter tag nobody renamed (its name is one of the preset's names in en,
-- pt-BR or es) gets its preset. The two lists below are the TypeScript tables
-- `FORUM_TAG_ICONS` + `FORUM_TAG_EMOJI_ALIASES` and `FORUM_TAG_PRESET_NAMES`;
-- `forum-tag-icons.test.ts` fails if they drift. A starter tag with no emoji
-- takes the preset's own icon, but one whose emoji staff chose and we cannot
-- map keeps that emoji and no icon, so the glyph they picked still shows.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'forum_tag_icons_presets_2026_10'
  ) THEN
    RETURN;
  END IF;

  UPDATE forum_tags t
     SET preset = p.preset
    FROM (VALUES
      ('question', 'question'),
      ('duvida', 'question'),
      ('dúvida', 'question'),
      ('duda', 'question'),
      ('bug', 'bug'),
      ('suggestion', 'suggestion'),
      ('sugestao', 'suggestion'),
      ('sugestão', 'suggestion'),
      ('sugerencia', 'suggestion'),
      ('guide', 'tutorial'),
      ('tutorial', 'tutorial'),
      ('release', 'release'),
      ('lancamento', 'release'),
      ('lançamento', 'release'),
      ('lanzamiento', 'release'),
      ('wip', 'wip'),
      ('discussion', 'discussion'),
      ('discussao', 'discussion'),
      ('discussão', 'discussion'),
      ('discusion', 'discussion'),
      ('discusión', 'discussion')
    ) AS p(name, preset)
   WHERE t.preset IS NULL AND lower(t.name) = p.name;

  UPDATE forum_tags t
     SET icon = e.icon
    FROM (VALUES
      ('❓', 'question'),
      ('🆘', 'help'),
      ('🐛', 'bug'),
      ('💡', 'idea'),
      ('📝', 'feedback'),
      ('💬', 'discussion'),
      ('🗳️', 'poll'),
      ('📢', 'announcement'),
      ('📰', 'news'),
      ('🚀', 'release'),
      ('🔄', 'update'),
      ('🛠️', 'wip'),
      ('💻', 'code'),
      ('📚', 'guide'),
      ('📜', 'rules'),
      ('✅', 'solved'),
      ('⚠️', 'warning'),
      ('🔒', 'security'),
      ('📌', 'pinned'),
      ('📅', 'event'),
      ('✨', 'showcase'),
      ('🎨', 'art'),
      ('📷', 'photo'),
      ('🎬', 'video'),
      ('🎞️', 'clip'),
      ('📺', 'stream'),
      ('🎵', 'music'),
      ('🎮', 'game'),
      ('😂', 'meme'),
      ('☕', 'offtopic'),
      ('👥', 'community'),
      ('🎁', 'gift'),
      ('🏆', 'trophy'),
      ('🔥', 'hot'),
      ('⭐', 'star'),
      ('❤️', 'heart'),
      ('🔗', 'link'),
      ('🛠', 'wip'),
      ('🔧', 'wip'),
      ('🔨', 'wip'),
      ('🚧', 'wip'),
      ('🗳', 'poll'),
      ('⚠', 'warning'),
      ('🚨', 'warning'),
      ('❤', 'heart'),
      ('💖', 'heart'),
      ('🎞', 'clip'),
      ('✂️', 'clip'),
      ('📣', 'announcement'),
      ('📖', 'guide'),
      ('🎉', 'event'),
      ('🗓️', 'event'),
      ('☑️', 'solved'),
      ('✔️', 'solved'),
      ('🙋', 'help'),
      ('🤔', 'question'),
      ('❔', 'question'),
      ('🧠', 'idea'),
      ('🎥', 'video'),
      ('📹', 'video'),
      ('🖼️', 'art'),
      ('🎧', 'music'),
      ('🎶', 'music'),
      ('🕹️', 'game'),
      ('🤣', 'meme'),
      ('🔐', 'security'),
      ('🛡️', 'security'),
      ('📍', 'pinned'),
      ('🌟', 'star'),
      ('🎙️', 'stream')
    ) AS e(emoji, icon)
   WHERE t.icon IS NULL AND btrim(t.emoji) = e.emoji;

  UPDATE forum_tags t
     SET icon = CASE t.preset
       WHEN 'question' THEN 'question'
       WHEN 'bug' THEN 'bug'
       WHEN 'suggestion' THEN 'idea'
       WHEN 'tutorial' THEN 'guide'
       WHEN 'release' THEN 'release'
       WHEN 'wip' THEN 'wip'
       WHEN 'discussion' THEN 'discussion'
     END
   WHERE t.icon IS NULL AND t.preset IS NOT NULL AND t.emoji IS NULL;

  INSERT INTO data_migrations (name) VALUES ('forum_tag_icons_presets_2026_10');
END $$;

CREATE TABLE IF NOT EXISTS forum_post_tags (
  post_id UUID NOT NULL REFERENCES forum_posts(channel_id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES forum_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, tag_id)
);
-- Tag filters (AND: one probe per selected tag), the tag's post count, and
-- the cascade when a tag is deleted.
CREATE INDEX IF NOT EXISTS idx_forum_post_tags_tag
  ON forum_post_tags (tag_id, post_id);

-- Who follows a post. Unused until the P2 reply push; created now so the
-- feature costs one schema deploy. `muted = TRUE` is an explicit "stop
-- following", kept so an automatic follow (the author's) never re-adds it.
CREATE TABLE IF NOT EXISTS forum_post_follows (
  post_id UUID NOT NULL REFERENCES forum_posts(channel_id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  muted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (post_id, user_id)
);
-- The account-delete cascade, and "what do I follow".
CREATE INDEX IF NOT EXISTS idx_forum_post_follows_user
  ON forum_post_follows (user_id, post_id);

-- Per-forum settings. A side table, not columns on `channels` (pitfall 22).
-- No row means the defaults below, which are `FORUM_SETTINGS_DEFAULTS` in
-- forums.ts. The guidelines are NOT here: they are the channel's topic.
CREATE TABLE IF NOT EXISTS forum_settings (
  forum_id UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  -- A post needs at least one tag.
  require_tag BOOLEAN NOT NULL DEFAULT FALSE,
  -- The list's order when the request names none.
  default_sort TEXT NOT NULL DEFAULT 'activity'
    CHECK (default_sort IN ('activity', 'created')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A webhook that targets a forum (P1b). A side table, not columns on
-- `webhooks`, for the same pitfall 22 reason. No row means the defaults:
-- every non-moderated tag allowed, no default tags, a 72 h dedupe window.
CREATE TABLE IF NOT EXISTS webhook_forum_settings (
  webhook_id UUID PRIMARY KEY REFERENCES webhooks(id) ON DELETE CASCADE,
  -- The tags this feed may apply. NULL = every non-moderated tag of the
  -- forum; a moderated tag is applied only when it is listed here.
  allowed_tag_ids UUID[],
  -- Applied when the payload names no tag that resolves ("Notícias").
  default_tag_ids UUID[] NOT NULL DEFAULT '{}',
  dedupe_window_hours INTEGER NOT NULL DEFAULT 72
    CHECK (dedupe_window_hours BETWEEN 0 AND 720)
);

-- A webhook post a moderator deleted, remembered by its dedupe key so the feed
-- re-sending the same item inside the window does not bring it back. Without
-- this, deleting a feed post was undone by the feed's next poll: the dedupe
-- lookup reads `forum_posts`, and the delete had just removed the only row
-- that named the key. The window counts from the deleted post's creation,
-- exactly as it does for a live post; the forum shell sweep drops rows past
-- the longest window (720 h). Written only by the post DELETE route, in the
-- delete's own transaction, never by a shell discard (a failed create must
-- stay retryable).
CREATE TABLE IF NOT EXISTS forum_dedupe_tombstones (
  forum_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  -- The deleted post's id, answered as `channel_id` to a repeat. No FK: the
  -- post is gone by definition.
  post_id UUID NOT NULL,
  post_created_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (forum_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_forum_dedupe_tombstones_age
  ON forum_dedupe_tombstones (post_created_at);

-- ============================================================ stories
--
-- A photo, a short video or a text card that lives for 24 hours, posted to
-- one or more servers the author is in and/or to their friends
-- (`packages/shared/src/stories.ts` is the wire contract). Behind the runtime
-- flags `stories` (per server) and `stories_friends` (global), both off.
--
-- The promise this schema keeps is that the bytes go away: `expires_at` is
-- read by every query (a late sweep never shows an expired story), the media
-- is deleted by the sweep a minute after expiry, and the row a week after
-- that. The exceptions are deliberate and are the only way a story outlives
-- its day: an open report, a report resolved in the last 30 days, a flagged
-- or refused scan (`hold_until`), and an illegal-content match
-- (`hold_forever`, never deleted by anything automatic; see
-- docs/CONTENT_SAFETY.md before touching one).
CREATE TABLE IF NOT EXISTS stories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SET NULL, not CASCADE: account deletion removes the author's stories and
  -- their bytes itself (services/account.ts), and a story something HOLDS (a
  -- report, a scan flag, an illegal-content match) must outlive the account
  -- as evidence. A NULL author is never served: every read joins `users`.
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'text')),
  -- pending: minted, waiting for its bytes. processing: a video whose frames
  -- are being checked. live: visible until expires_at. expired: past it.
  -- deleted: by its author, by an operator, or refused by the scanner.
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'live', 'expired', 'deleted')),
  caption TEXT CHECK (char_length(caption) <= 200),
  text_body TEXT CHECK (char_length(text_body) <= 280),
  -- A palette key (`STORY_BACKGROUNDS`), text kind only. No CHECK so a new
  -- colour is a client change, not a constraint swap.
  background TEXT,
  -- `{ "type": "call", "serverId", "channelId" }`; phase 2 adds types.
  sticker JSONB,
  replies_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  -- stories/<authorId>/<storyId>/<uuid>.<jpg|webp|png|mp4>, never client chosen.
  media_storage_key TEXT UNIQUE,
  media_content_type TEXT,
  media_byte_size INTEGER,
  media_width INTEGER,
  media_height INTEGER,
  media_duration_ms INTEGER,
  -- Video only: stories/<authorId>/<storyId>/poster.jpg, a frame at 0.5 s.
  poster_storage_key TEXT UNIQUE,
  scan_status TEXT NOT NULL DEFAULT 'unscanned'
    CHECK (scan_status IN ('unscanned', 'pass', 'flagged', 'rejected', 'error', 'skipped')),
  scan_provider TEXT,
  scan_score REAL,
  scan_labels JSONB,
  scanned_at TIMESTAMPTZ,
  -- The video job's lease: a row claimed longer ago than the lease is taken
  -- again, so a worker that died mid-job does not strand the story.
  processing_claimed_at TIMESTAMPTZ,
  processing_attempts INTEGER NOT NULL DEFAULT 0,
  processing_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  -- published_at + 24 hours.
  expires_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  -- A flagged or refused scan holds the bytes until this time. NULL = none.
  hold_until TIMESTAMPTZ,
  -- An illegal-content match. Never auto-deleted at any age.
  hold_forever BOOLEAN NOT NULL DEFAULT FALSE,
  media_deleted_at TIMESTAMPTZ,
  CHECK ((kind = 'text') = (media_storage_key IS NULL)),
  CHECK (kind <> 'text' OR (text_body IS NOT NULL AND background IS NOT NULL)),
  CHECK (status <> 'live' OR (published_at IS NOT NULL AND expires_at IS NOT NULL))
);

-- An author's live stories, for the strip's own ring and the viewer.
CREATE INDEX IF NOT EXISTS idx_stories_author_live
  ON stories (author_id, expires_at DESC) WHERE status = 'live';
-- The expiry sweep's first step.
CREATE INDEX IF NOT EXISTS idx_stories_expiry
  ON stories (expires_at) WHERE status = 'live';
-- Orphans (never published) and the video job's claim.
CREATE INDEX IF NOT EXISTS idx_stories_pending
  ON stories (created_at) WHERE status IN ('pending', 'processing');
-- The media sweep: bytes not yet deleted.
CREATE INDEX IF NOT EXISTS idx_stories_media_sweep
  ON stories (expires_at)
  WHERE media_deleted_at IS NULL AND media_storage_key IS NOT NULL;
-- A create's idempotency key (`createStorySchema.requestId`): a retried
-- create answers the story it already made instead of posting another.
ALTER TABLE stories ADD COLUMN IF NOT EXISTS request_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS uq_stories_author_request
  ON stories (author_id, request_id) WHERE request_id IS NOT NULL;

-- The media sweep's lease: a delete claimed and not finished (a process
-- that died mid-delete) is taken again after it lapses. `media_deleted_at` is
-- written only once every object is gone.
ALTER TABLE stories ADD COLUMN IF NOT EXISTS media_delete_claimed_at TIMESTAMPTZ;

-- The posting budget (`STORY_POSTS_PER_DAY`), counted per author.
CREATE INDEX IF NOT EXISTS idx_stories_author_created
  ON stories (author_id, created_at DESC);

-- Where a story is visible. server_id NULL = the author's friends, evaluated
-- at read time (unfriending removes access at once, nothing to undo).
-- `expires_at` is copied from the story when it goes live, so the strip reads
-- one index; NULL until then, which keeps a pending story out of every strip.
-- `removed_*` is a moderator taking it out of THIS server only.
CREATE TABLE IF NOT EXISTS story_audiences (
  story_id UUID NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  server_id UUID REFERENCES servers(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  removed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  removed_reason TEXT CHECK (char_length(removed_reason) <= 200)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_story_audience_server
  ON story_audiences (story_id, server_id) WHERE server_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_story_audience_friends
  ON story_audiences (story_id) WHERE server_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_story_audience_strip
  ON story_audiences (server_id, expires_at DESC) WHERE removed_at IS NULL;
-- Every story's own audiences (reads, and the cascade when a story row goes).
-- The two unique indexes above are partial, so neither serves `story_id = $1`.
CREATE INDEX IF NOT EXISTS idx_story_audience_story ON story_audiences (story_id);

-- One row per viewer per story. The author's own views are never written.
-- One reaction per viewer, changeable; a reaction never creates a message.
CREATE TABLE IF NOT EXISTS story_views (
  story_id UUID NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reaction TEXT CHECK (reaction IN ('gg', 'fire', 'joy', 'wow', 'skull', 'clap')),
  reacted_at TIMESTAMPTZ,
  replied_at TIMESTAMPTZ,
  PRIMARY KEY (story_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS idx_story_views_viewer
  ON story_views (viewer_id, viewed_at DESC);
-- The author's viewers sheet, newest first, keyset on (viewed_at, viewer_id).
CREATE INDEX IF NOT EXISTS idx_story_views_recent
  ON story_views (story_id, viewed_at DESC, viewer_id DESC);

-- The author's own counts, kept by a trigger so a read never recounts a
-- story's whole audience. A view row also leaves when its VIEWER's account is
-- deleted (`viewer_id` cascades), so a delete counts down too; when the story
-- itself is being deleted the UPDATE finds no row, which is fine.
ALTER TABLE stories ADD COLUMN IF NOT EXISTS view_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS reaction_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS reply_count INTEGER NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION pqp_sync_story_view_counts() RETURNS TRIGGER AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    UPDATE stories
       SET view_count = view_count + 1,
           reaction_count = reaction_count + (NEW.reaction IS NOT NULL)::int,
           reply_count = reply_count + (NEW.replied_at IS NOT NULL)::int
     WHERE id = NEW.story_id;
  ELSIF (TG_OP = 'DELETE') THEN
    UPDATE stories
       SET view_count = GREATEST(view_count - 1, 0),
           reaction_count = GREATEST(reaction_count - (OLD.reaction IS NOT NULL)::int, 0),
           reply_count = GREATEST(reply_count - (OLD.replied_at IS NOT NULL)::int, 0)
     WHERE id = OLD.story_id;
  ELSIF (TG_OP = 'UPDATE') THEN
    IF (OLD.reaction IS NULL) <> (NEW.reaction IS NULL)
       OR (OLD.replied_at IS NULL) <> (NEW.replied_at IS NULL) THEN
      UPDATE stories
         SET reaction_count = GREATEST(reaction_count
               + (NEW.reaction IS NOT NULL)::int - (OLD.reaction IS NOT NULL)::int, 0),
             reply_count = GREATEST(reply_count
               + (NEW.replied_at IS NOT NULL)::int - (OLD.replied_at IS NOT NULL)::int, 0)
       WHERE id = NEW.story_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_story_view_counts ON story_views;
CREATE TRIGGER trg_story_view_counts
  AFTER INSERT OR UPDATE OR DELETE ON story_views
  FOR EACH ROW EXECUTE FUNCTION pqp_sync_story_view_counts();

-- Seed the counters for any views written before the trigger existed. Once.
-- No live write can interleave: this file runs as one transaction, and the
-- `ALTER TABLE stories` above holds ACCESS EXCLUSIVE on `stories` (which every
-- view write's trigger updates) until it commits. The rows are few: stories
-- are deleted a week after expiry, so `story_views` holds about eight days.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'story_view_counts_backfill_2026_10'
  ) THEN
    RETURN;
  END IF;

  UPDATE stories s
     SET view_count = c.views, reaction_count = c.reactions, reply_count = c.replies
    FROM (
      SELECT story_id, COUNT(*)::int AS views, COUNT(reaction)::int AS reactions,
             COUNT(replied_at)::int AS replies
        FROM story_views GROUP BY story_id
    ) c
   WHERE c.story_id = s.id;

  INSERT INTO data_migrations (name) VALUES ('story_view_counts_backfill_2026_10');
END $$;

-- "Silenciar stories do Caio": hides an author from the muter's strips. The
-- author is never told, and their view list is unaffected.
CREATE TABLE IF NOT EXISTS story_mutes (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, muted_user_id),
  CHECK (user_id <> muted_user_id)
);

-- The one-time in-app card an author gets when staff remove their story from
-- a server ("A staff tirou teu story do X", with the reason). No push. The
-- server's name is a snapshot so the card still reads after a rename.
CREATE TABLE IF NOT EXISTS story_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'removed' CHECK (kind IN ('removed')),
  story_id UUID REFERENCES stories(id) ON DELETE SET NULL,
  server_id UUID REFERENCES servers(id) ON DELETE SET NULL,
  server_name TEXT,
  reason TEXT CHECK (char_length(reason) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_story_notices_open
  ON story_notices (user_id, created_at DESC) WHERE acked_at IS NULL;
-- `story_id ... ON DELETE SET NULL` looks notices up by story.
CREATE INDEX IF NOT EXISTS idx_story_notices_story
  ON story_notices (story_id) WHERE story_id IS NOT NULL;

-- Which processes can check a video's frames (ffmpeg present), refreshed by
-- each one's stories job. `GET /api/stories/config` reads it so that, with a
-- scanner configured, video is offered only while something can scan it,
-- rather than posted unscanned or left waiting forever.
CREATE TABLE IF NOT EXISTS story_media_processors (
  instance_id TEXT PRIMARY KEY,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- COMPOSER V2: layers placed on the story's 9:16 canvas (text, photos, the
-- call, mentions, a drawing), validated by `createStorySchema`
-- (packages/shared/src/stories.ts) before they get here. `layers` is the
-- author's own array with one difference: an image or drawing layer holds the
-- storage key of its object (`mediaKey`, server-minted, never client chosen)
-- and the read path swaps it for a presigned URL. `layer_keys` is the same
-- keys as a column, so the media sweep can find a story's layer objects
-- without parsing JSON, and a story with only layer objects (a text card with
-- a photo on it) is swept like any other. `alt_text` is the spoken version.
ALTER TABLE stories ADD COLUMN IF NOT EXISTS layers JSONB NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(layers) = 'array' AND jsonb_array_length(layers) <= 20);
ALTER TABLE stories ADD COLUMN IF NOT EXISTS alt_text TEXT
  CHECK (char_length(alt_text) <= 500);
ALTER TABLE stories ADD COLUMN IF NOT EXISTS layer_keys TEXT[] NOT NULL DEFAULT '{}';
-- The media sweep's claim for a story whose only bytes are layer objects.
CREATE INDEX IF NOT EXISTS idx_stories_layer_sweep
  ON stories (expires_at)
  WHERE media_deleted_at IS NULL AND cardinality(layer_keys) > 0;

-- A DM reply quotes the story it answers. SET NULL when the story row is
-- finally deleted; the quote reads "Story expirou" long before that. Added
-- without the constraint first, then the constraint NOT VALID: every existing
-- row is NULL, and validating would scan all of `messages` under lock for
-- nothing. The index is built CONCURRENTLY at boot (`CONCURRENT_INDEXES` in
-- db.ts), because without it every story row deletion scans `messages`.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS story_id UUID;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'messages'::regclass
       AND conname = 'messages_story_id_fkey'
  ) THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_story_id_fkey
      FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE SET NULL
      NOT VALID;
  END IF;
END $$;

-- Story reports (`subject_type = 'story'`, allowed by
-- `reports_subject_type_check` above). The subject is the story; the caption
-- or text is copied into `story_snapshot` (never `content_snapshot`, which the
-- table's first CHECK reserves for message reports). A story with an open
-- report, or one resolved in the last 30 days, is held by the sweep.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reported_story_id UUID
  REFERENCES stories(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS story_snapshot TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'reports'::regclass
       AND conname = 'reports_story_subject_check'
  ) THEN
    ALTER TABLE reports
      ADD CONSTRAINT reports_story_subject_check
      -- One-directional, like `reports_server_subject_check`: the story row
      -- is deleted long before the report, and the report must survive it.
      CHECK (subject_type = 'story' OR reported_story_id IS NULL);
  END IF;
END $$;

-- The story-report indexes (dedupe and the sweep's hold check) are built
-- CONCURRENTLY at boot (`CONCURRENT_INDEXES` in db.ts), so adding them never
-- blocks writes to `reports` while the existing rows are scanned.

-- Baú reports (`subject_type = 'bau_post'` and `'bau_comment'`): one post, or
-- one comment, in a server's Baú. Additive: older builds never write either
-- kind. The subject's id is a SET NULL reference like every other subject, so
-- deleting the post (the first thing an offender does) keeps the report, and
-- the words as they were reported live in `bau_snapshot` (never
-- `content_snapshot`, which the table's first CHECK reserves for message
-- reports). A comment report also names its post, so the moderator's card can
-- open the thread around it. Rewritten only when the constraint does not
-- already allow the kinds, so a boot that changes nothing does not drop it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'reports'::regclass
       AND conname = 'reports_subject_type_check'
       AND pg_get_constraintdef(oid) LIKE '%bau_comment%'
  ) THEN
    ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_subject_type_check;
    ALTER TABLE reports
      ADD CONSTRAINT reports_subject_type_check
      CHECK (subject_type IN (
        'message', 'user', 'server', 'story', 'bau_post', 'bau_comment'
      ));
  END IF;
END $$;

ALTER TABLE reports ADD COLUMN IF NOT EXISTS reported_bau_post_id UUID
  REFERENCES community_home_posts(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS reported_bau_comment_id UUID
  REFERENCES community_home_comments(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS bau_snapshot TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'reports'::regclass
       AND conname = 'reports_bau_subject_check'
  ) THEN
    ALTER TABLE reports
      ADD CONSTRAINT reports_bau_subject_check
      -- One-directional, like the story check: the post is deleted long
      -- before the report, and the report must survive it.
      CHECK (
        subject_type IN ('bau_post', 'bau_comment')
        OR (reported_bau_post_id IS NULL AND reported_bau_comment_id IS NULL)
      );
  END IF;
END $$;

-- The two Baú dedupe indexes are built CONCURRENTLY at boot
-- (`CONCURRENT_INDEXES` in db.ts).

-- Second look (Apple Guideline 1.2, our Terms: "we review every report within
-- 24 hours"). A report about a server's channel is filed to that server's own
-- queue, and its owner or staff may close it. When they do, the pqp team has
-- not reviewed anything, so the closing writes ONE copy into the instance
-- queue (`server_id` NULL, `context_kind` 'none', still `open`, `created_at`
-- kept so the 24 hour clock does not restart). `escalated_from` names the
-- original: it makes the copy idempotent (unique index built at boot, see
-- `idx_reports_escalated_from` in db.ts) and lets the reporter's own views, the
-- flood cap and a moderator's "other reports" skip it instead of counting one
-- report twice. SET NULL, because the original is pruned 90 days after it is
-- resolved and an open copy must outlive that.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS escalated_from BIGINT
  REFERENCES reports(id) ON DELETE SET NULL;

-- POST_STORIES (bit 25 = 33554432): post a story to the server. On for
-- @everyone by default, like SEND_MESSAGES, so staff can take it away per
-- role; listed communities too (they add a 72 h account age rule in code).
-- Also ORed onto the seeded Manager and Admin cargos, whose stored masks mean
-- "everything", so they keep meaning it. One-shot via data_migrations: an
-- owner who later turns the bit off must never see it come back.
DO $$
DECLARE
  post_stories CONSTANT BIGINT := 33554432;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'post_stories_bit_2026_10'
  ) THEN
    RETURN;
  END IF;

  WITH changed AS (
    UPDATE roles
       SET permissions = permissions | post_stories
     WHERE (permissions & post_stories) = 0
       AND (is_everyone OR system_key IN ('manager', 'admin'))
    RETURNING server_id
  )
  UPDATE servers
     SET permissions_version = permissions_version + 1
   WHERE id IN (SELECT DISTINCT server_id FROM changed);

  INSERT INTO data_migrations (name) VALUES ('post_stories_bit_2026_10');
END $$;

-- MANAGE_EMOJI (bit 28 = 268435456; bits 26 and 27 are the call soundboard's): upload, rename and delete custom server
-- emoji. ORed onto the seeded Admin cargo, whose stored mask means
-- "everything", like post_stories_bit_2026_10. Never onto the Manager,
-- @everyone, the Moderator or a homemade cargo: an owner grants it there from
-- the role editor. The owner person already resolves to every bit. One-shot
-- via data_migrations, so a bit an owner turns off never comes back.
DO $$
DECLARE
  manage_emoji CONSTANT BIGINT := 268435456;
BEGIN
  IF EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'manage_emoji_bit_2026_10_b28'
  ) THEN
    RETURN;
  END IF;

  WITH changed AS (
    UPDATE roles
       SET permissions = permissions | manage_emoji
     WHERE (permissions & manage_emoji) = 0
       AND system_key = 'admin'
    RETURNING server_id
  )
  UPDATE servers
     SET permissions_version = permissions_version + 1
   WHERE id IN (SELECT DISTINCT server_id FROM changed);

  INSERT INTO data_migrations (name) VALUES ('manage_emoji_bit_2026_10_b28');
END $$;

-- THE CHANNEL LIST, ONE ORDER PER PARENT (services/channel-layout.ts).
--
-- Step 0, once per database: the loose channels of every server (no category,
-- not a category, not a thread) were numbered per type. Renumber them into one
-- sequence in the order the web drew them: text and forums, then voice, then
-- watch party, each by its old position. A client that filters by type and
-- sorts by position reads exactly what it read before; every later write
-- (create, move, delete, the full-order PUT) keeps the one sequence.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM data_migrations WHERE name = 'channel_top_level_unify_2026_10'
  ) THEN
    WITH ranked AS (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY server_id
               ORDER BY CASE WHEN type IN ('text', 'forum') THEN 0
                             WHEN type = 'voice' THEN 1 ELSE 2 END,
                        position, created_at, id
             ) - 1 AS pos
        FROM channels
       WHERE kind = 'server' AND server_id IS NOT NULL AND parent_id IS NULL
         AND type NOT IN ('category', 'thread')
    )
    UPDATE channels c SET position = r.pos
      FROM ranked r
     WHERE c.id = r.id AND c.position IS DISTINCT FROM r.pos;
    INSERT INTO data_migrations (name) VALUES ('channel_top_level_unify_2026_10');
  END IF;
END $$;

-- Bumped by every write that changes the shape of a server's channel list
-- (create, delete, move, a category rename, the full-order PUT, a migration),
-- so a drag made against an old list is refused with 409 instead of undoing
-- somebody else's change.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS channel_layout_version INTEGER NOT NULL DEFAULT 0;

-- One row per server whose channel list moved to the mixed layout (or was
-- found already in it: `category_id` NULL is a recorded no-op). The row is
-- what makes the migration idempotent, and `snapshot` ([{id, parent_id,
-- position}] of every sidebar row before the move) is what the operator's
-- revert restores. A reverted row stays, with `reverted_at`, so the job never
-- migrates that server again on its own.
CREATE TABLE IF NOT EXISTS channel_layout_migrations (
  server_id   UUID PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  category_id UUID REFERENCES channels(id) ON DELETE SET NULL,
  snapshot    JSONB NOT NULL DEFAULT '[]'::jsonb,
  migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reverted_at TIMESTAMPTZ
);

-- Custom server emoji (`packages/shared/src/server-emoji.ts`). A row per emoji
-- because a message stores `<:name:id>` and must keep resolving across a
-- rename. The bytes live in the attachment bucket under
-- `servers/<server_id>/emoji/`, exactly like the icon; the row is only written
-- after the claim has HEADed the object. The name CHECK mirrors
-- `SERVER_EMOJI_NAME_PATTERN`; the count limit is enforced by the route.
CREATE TABLE IF NOT EXISTS server_emoji (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id   UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (name ~ '^[a-z0-9_]{2,32}$'),
  storage_key TEXT NOT NULL,
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The image scan's verdict, same columns and meaning as on
  -- `message_attachments` (docs/CONTENT_SAFETY.md). A row only exists for an
  -- emoji the scan let through, so `rejected` never appears here: a refused
  -- upload goes to `server_emoji_quarantine` instead.
  scan_status   TEXT NOT NULL DEFAULT 'unscanned'
    CHECK (scan_status IN ('unscanned', 'skipped', 'pass', 'flagged', 'error')),
  scan_provider TEXT,
  scan_score    REAL,
  scan_labels   JSONB,
  scanned_at    TIMESTAMPTZ,
  UNIQUE (server_id, name)
);

-- Emoji uploads the image scan refused. The object is kept as evidence and is
-- never served (no `server_emoji` row names it); `sweepQuarantinedServerEmoji`
-- deletes it after CONTENT_SCAN_QUARANTINE_DAYS, and never one labelled
-- `illegal` or `csam_suspected`. Same hold as Baú's `quarantined_at`.
-- `server_id` goes NULL when the server is deleted, so the row (the only thing
-- that names the object) outlives it and the hold and the sweep still apply.
CREATE TABLE IF NOT EXISTS server_emoji_quarantine (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id      UUID REFERENCES servers(id) ON DELETE SET NULL,
  uploader_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  name           TEXT NOT NULL,
  storage_key    TEXT NOT NULL UNIQUE,
  scan_provider  TEXT,
  scan_score     REAL,
  scan_labels    JSONB,
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_server_emoji_quarantine_at
  ON server_emoji_quarantine (quarantined_at);

-- ============================================================ story uploads
--
-- Eager story uploads (`POST /api/stories/uploads`): a photo, a video or a
-- layer image is put in storage the moment the author has it, before any story
-- row exists, so Post only has to create and publish. A row is one object
-- under `stories/<user>/uploads/<id>.<ext>`, never client chosen.
--
-- CLAIM: `POST /api/stories` with the id copies the object (server side) to
-- the new story's own prefix and stamps `claimed_story_id` in the same
-- transaction as the story insert, so an upload backs one story, once. The
-- story owns the copy from then on; the source is deleted at once and again
-- by the sweep (a claimed row is a one hour tombstone).
--
-- SWEEP (`sweepStories`): an UNCLAIMED upload older than
-- `STORY_UPLOAD_UNCLAIMED_HOURS` (6) loses its object and its row, as does one
-- whose account is gone (`user_id` is nulled, never cascaded, because the row
-- is the only thing that names the object).
CREATE TABLE IF NOT EXISTS story_uploads (
  id                UUID PRIMARY KEY,
  user_id           UUID REFERENCES users(id) ON DELETE SET NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('base', 'layer')),
  storage_key       TEXT NOT NULL,
  content_type      TEXT NOT NULL,
  byte_size         INTEGER NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_story_id  UUID,
  claimed_at        TIMESTAMPTZ,
  -- The story-side key the claim copied this object to.
  claimed_key       TEXT,
  -- Lease for the sweep's delete, same idea as `stories.media_delete_claimed_at`.
  delete_claimed_at TIMESTAMPTZ,
  -- The author threw it away (`DELETE /api/stories/uploads/:id`). Nothing may
  -- claim it from here on. The row outlives the object by two hours so the
  -- sweep can delete the object once more, after the presigned PUT URL has
  -- expired: an aborted browser PUT can still land after the first delete.
  discarded_at      TIMESTAMPTZ,
  -- Every story-prefix key a create attempt MEANT to copy this object to,
  -- written BEFORE the copy: a copy made ahead of the story's transaction has
  -- no story row yet, so this row is what lets the sweep find it if the
  -- process dies or the cleanup fails. The key the claim kept is `claimed_key`
  -- and belongs to the story; the others are leftovers of refused attempts.
  copy_keys         TEXT[] NOT NULL DEFAULT '{}'
);
ALTER TABLE story_uploads ADD COLUMN IF NOT EXISTS discarded_at TIMESTAMPTZ;
ALTER TABLE story_uploads ADD COLUMN IF NOT EXISTS copy_keys TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_story_uploads_user_open
  ON story_uploads (user_id) WHERE claimed_story_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_story_uploads_created
  ON story_uploads (created_at);

-- ------------------------------------------------------------------ forwards
-- Encaminhar: a message that carries a SNAPSHOT of a Baú post or of another
-- message, drawn as a card under the body (the forwarder's own comment, or a
-- plain fallback line). The shape is `messageForwardSchema` in
-- packages/shared/src/forward.ts. Nullable, no default, so adding it is a
-- metadata-only change on a table this size and every ordinary message stays
-- NULL. The column is only ever written by `createMessage` for a message the
-- forward route built, and read back through `mapMessage`, which validates it:
-- a value this build cannot parse leaves as an ordinary message.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS forward JSONB;

-- ============================================================ Seguir (Baú follows)
--
-- The owner's own switch for being followed: off by default, so a server that
-- opens Seguir through the flag is still not followable until its Manage Server
-- staff turn this on in the Baú settings. Read with the flag and the Baú switch.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS bau_follow_allowed BOOLEAN NOT NULL DEFAULT FALSE;

-- A follow points ONE source server's Baú at ONE text channel of another
-- server. When the source publishes a free post, `bau-follow-delivery.ts`
-- posts a forward card into every followed channel as the source (a
-- webhook-style pseudo identity, never a person). Behind the per-server
-- runtime flag `bau_follow`, read for the SOURCE.
--
-- `created_by` is the authority the delivery re-checks: the person who set the
-- follow up must still be able to manage webhooks or channels in the
-- destination. Nulled (not cascaded) when their account goes, which the
-- delivery reads as lost authority and pauses on.
--
-- `since_at` is the line no post may be older than: a follow only ever carries
-- what is published AFTER it was made (or after it was last resumed), never
-- the backlog.
CREATE TABLE IF NOT EXISTS bau_follows (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_server_id  UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  target_server_id  UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  target_channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  role_ping_id      UUID REFERENCES roles(id) ON DELETE SET NULL,
  since_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paused_at         TIMESTAMPTZ,
  paused_reason     TEXT CHECK (paused_reason IS NULL OR paused_reason IN ('permissions', 'banned')),
  permission_failures INT NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_server_id, target_channel_id)
);

-- A database that has the older two-word check (permissions only) gets the wider one.
DO $$
BEGIN
  -- Only a table that still has the narrow check is touched, so a replay of this
  -- file on a current database does no work and takes no lock.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'bau_follows_paused_reason_check'
       AND conrelid = 'bau_follows'::regclass
       AND pg_get_constraintdef(oid) NOT LIKE '%banned%'
  ) THEN
    ALTER TABLE bau_follows DROP CONSTRAINT bau_follows_paused_reason_check;
    ALTER TABLE bau_follows
      ADD CONSTRAINT bau_follows_paused_reason_check
      CHECK (paused_reason IS NULL OR paused_reason IN ('permissions', 'banned'));
  END IF;
EXCEPTION
  WHEN others THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_bau_follows_target_server
  ON bau_follows (target_server_id);
CREATE INDEX IF NOT EXISTS idx_bau_follows_target_channel
  ON bau_follows (target_channel_id);

-- A source may refuse a destination server: its follows are removed and a new
-- one is refused. Keyed on the destination SERVER, not the channel.
CREATE TABLE IF NOT EXISTS bau_follow_blocks (
  source_server_id  UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  blocked_server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_server_id, blocked_server_id)
);

-- One row per (post, follow): the dedupe. `post_id` deliberately has NO
-- foreign key: a deleted post must still find the messages it delivered, so
-- the delivery rows outlive the post and the sweep deletes the messages, then
-- the row. `message_id` is SET NULL when somebody deletes the delivered
-- message by hand, which leaves a `delivered` row with no message: done, never
-- redelivered.
--
-- status: pending (due at `next_attempt_at`), delivering (claimed under
-- `claim_id` until `claimed_until`), delivered, retracted (the post stopped
-- being a free published post, the message is gone; goes back to pending when
-- it qualifies again), dead (retries used up).
CREATE TABLE IF NOT EXISTS bau_follow_deliveries (
  post_id          UUID NOT NULL,
  follow_id        UUID NOT NULL REFERENCES bau_follows(id) ON DELETE CASCADE,
  source_server_id UUID NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivering', 'delivered', 'retracted', 'dead')),
  message_id       UUID REFERENCES messages(id) ON DELETE SET NULL,
  attempts         INT NOT NULL DEFAULT 0,
  next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claim_id         UUID,
  claimed_until    TIMESTAMPTZ,
  last_error       TEXT,
  snapshot_hash    TEXT,
  post_updated_at  TIMESTAMPTZ,
  delivered_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, follow_id)
);

-- Serves the claim: the posts with something due (a skip scan on `post_id`) and,
-- per post, its due rows in order.
CREATE INDEX IF NOT EXISTS idx_bau_follow_deliveries_due_by_post
  ON bau_follow_deliveries (post_id, next_attempt_at, follow_id)
  WHERE status IN ('pending', 'delivering');
CREATE INDEX IF NOT EXISTS idx_bau_follow_deliveries_follow
  ON bau_follow_deliveries (follow_id);
CREATE INDEX IF NOT EXISTS idx_bau_follow_deliveries_message
  ON bau_follow_deliveries (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bau_follow_deliveries_delivered
  ON bau_follow_deliveries (post_id) WHERE status = 'delivered';
-- The quota (what went out in the last minute) and the retract / edit passes
-- (delivered in the last 90 days) read the ledger by time, not by post.
CREATE INDEX IF NOT EXISTS idx_bau_follow_deliveries_delivered_at
  ON bau_follow_deliveries (delivered_at) WHERE delivered_at IS NOT NULL;

-- Server bots (docs/plans/CUSTOM_BOTS.md). A bot is a `users` row with
-- `is_character` (so it carries the bot mark, cannot DM, cannot join voice and
-- is skipped by outgoing webhooks) plus this row, which says whose it is and
-- what it knows. Nothing authenticates as it: pqp's own worker posts for it.
-- One per server while pqp pays for every reply; the unique index is the rule,
-- and dropping it is how that number goes up.
CREATE TABLE IF NOT EXISTS server_bots (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id   UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona     TEXT NOT NULL DEFAULT '',
  knowledge   TEXT NOT NULL DEFAULT '',
  -- The channels it answers in. Empty answers nowhere, so a new channel is
  -- never one the bot talks in until somebody ticks it.
  channel_ids UUID[] NOT NULL DEFAULT '{}',
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  -- Also wake on the bot's name said as a whole word, not only on @handle.
  -- Off by default: a name like "Caio" is also somebody in the room.
  answer_to_name BOOLEAN NOT NULL DEFAULT FALSE,
  -- `provider:model` from the deployment's offered list (BOTS_MODEL_CHOICES).
  -- NULL, or a pick no longer offered, answers with the default.
  model       TEXT,
  -- The tools switched on (SERVER_BOT_TOOLS names). NULL is the default set,
  -- so a tool added later reaches existing bots only through the default.
  tools       TEXT[],
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_server_bots_one_per_server
  ON server_bots (server_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_server_bots_user ON server_bots (user_id);

-- One reply to write. Enqueued after the triggering message commits, claimed
-- with FOR UPDATE SKIP LOCKED plus a lease (the `speech_jobs` shape), and
-- unique per (bot, message) so a replayed send never queues a second answer.
-- The run id doubles as the reply's nonce, which is what keeps a run claimed
-- twice (a model call that outlived its lease) from posting twice.
CREATE TABLE IF NOT EXISTS server_bot_runs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id           UUID NOT NULL REFERENCES server_bots(id) ON DELETE CASCADE,
  channel_id       UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  -- SET NULL, not CASCADE: the member caps count these rows, and deleting
  -- the question after its answer must not give the quota back.
  message_id       UUID REFERENCES messages(id) ON DELETE SET NULL,
  requester_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'running', 'done', 'skipped', 'failed')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  leased_by        TEXT,
  lease_expires_at TIMESTAMPTZ,
  outcome          TEXT,
  -- Set on a run that answers a plan's confirmation ("sim" / "não") rather
  -- than a question: it runs no model and executes or cancels that plan.
  plan_id          UUID,
  -- Not called by name: the member's next message after an answer. The model
  -- may answer SKIP when it was meant for somebody else.
  follow_up        BOOLEAN NOT NULL DEFAULT FALSE,
  -- A plan card's button: 'yes' or 'no'. NULL reads the trigger's own text
  -- ("sim" / "não").
  decision         TEXT CHECK (decision IN ('yes', 'no')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_server_bot_runs_message
  ON server_bot_runs (bot_id, message_id);
-- Databases made before the line above changed: same rule, applied once.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'server_bot_runs_message_id_fkey' AND confdeltype = 'c'
  ) THEN
    ALTER TABLE server_bot_runs DROP CONSTRAINT server_bot_runs_message_id_fkey;
    ALTER TABLE server_bot_runs ALTER COLUMN message_id DROP NOT NULL;
    ALTER TABLE server_bot_runs ADD CONSTRAINT server_bot_runs_message_id_fkey
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_server_bot_runs_due
  ON server_bot_runs (created_at) WHERE status IN ('queued', 'running');

-- Replies per server per São Paulo day (bot-stats.ts `botDay`), reserved before the model is called (a
-- conditional upsert, so two workers cannot both take the last one).
CREATE TABLE IF NOT EXISTS server_bot_usage_daily (
  day           DATE NOT NULL,
  server_id     UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  replies       INTEGER NOT NULL DEFAULT 0,
  refused       INTEGER NOT NULL DEFAULT 0,
  input_tokens  BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, server_id)
);

-- The whole deployment's model spend per São Paulo day, in millionths of a dollar.
-- Each call reserves its worst case first and settles to the real cost after,
-- so the ceiling holds across every worker even while calls are in flight.
CREATE TABLE IF NOT EXISTS server_bot_spend_daily (
  day             DATE PRIMARY KEY,
  reserved_micros BIGINT NOT NULL DEFAULT 0,
  calls           INTEGER NOT NULL DEFAULT 0,
  refused         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_server_bot_runs_requester
  ON server_bot_runs (bot_id, requester_id, created_at);

-- A batch of actions a bot staged for one request. Few and reversible runs at
-- once (`executing` from birth); otherwise it waits `pending` for the
-- requester's "sim". The actions and their wording are built by code at
-- staging time, so what a "sim" approves is exactly what was shown. Claimed
-- with a conditional UPDATE, so a double "sim" runs it once.
CREATE TABLE IF NOT EXISTS server_bot_plans (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id           UUID NOT NULL REFERENCES server_bots(id) ON DELETE CASCADE,
  server_id        UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  channel_id       UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  requester_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- The run that staged it. Unique so a re-claimed run finds its plan instead
  -- of asking the model again.
  run_id           UUID NOT NULL UNIQUE,
  -- The bot's message that shows the plan, once posted: its card is updated
  -- when the plan is decided, and a button's answer replies to it.
  message_id       UUID,
  actions          JSONB NOT NULL,
  status           TEXT NOT NULL
                   CHECK (status IN ('pending', 'executing', 'done', 'cancelled', 'expired')),
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_server_bot_plans_pending
  ON server_bot_plans (bot_id, channel_id, requester_id) WHERE status = 'pending';

-- One row per executed step, written BEFORE the step runs. A worker that
-- takes over a plan never runs a step that already has a row: `running` with
-- no outcome means "may have happened" and is not retried.
CREATE TABLE IF NOT EXISTS server_bot_actions (
  plan_id          UUID NOT NULL REFERENCES server_bot_plans(id) ON DELETE CASCADE,
  step             INTEGER NOT NULL,
  bot_id           UUID NOT NULL REFERENCES server_bots(id) ON DELETE CASCADE,
  tool             TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  result           JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (plan_id, step)
);
CREATE INDEX IF NOT EXISTS idx_server_bot_actions_hour
  ON server_bot_actions (bot_id, created_at);

-- The role a bot acts through, made with the bot: exactly the permissions its
-- switched-on tools need, never more than whoever switched them on holds, at
-- the lowest custom rank so it outranks nobody. Deleting the role takes those
-- powers away (SET NULL); the next save of the bot's tools makes it again.
ALTER TABLE server_bots ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES roles(id) ON DELETE SET NULL;

-- What started a run and what it cost, written as each model call returns.
-- `trigger`: mention, reply, name, follow_up, decision (a plan's "sim") or
-- answer (a question card's button, which posts no message).
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS trigger TEXT;
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS turns INTEGER NOT NULL DEFAULT 0;
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS input_tokens BIGINT NOT NULL DEFAULT 0;
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS output_tokens BIGINT NOT NULL DEFAULT 0;
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS cost_micros BIGINT NOT NULL DEFAULT 0;
-- The part of input_tokens served from Anthropic's prompt cache (billed at a
-- tenth) and written to it (1.25x). input_tokens stays the whole input.
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS cache_read_tokens BIGINT NOT NULL DEFAULT 0;
ALTER TABLE server_bot_runs ADD COLUMN IF NOT EXISTS cache_write_tokens BIGINT NOT NULL DEFAULT 0;

-- A fixed welcome the bot posts when somebody joins (no model call, costs
-- nothing): on or off, where, and the text staff wrote (null is the default).
-- `server_bot_welcomes` remembers who was welcomed, so leaving and joining
-- again is not welcomed twice, and caps a raid to a few posts an hour.
ALTER TABLE server_bots ADD COLUMN IF NOT EXISTS welcome_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE server_bots ADD COLUMN IF NOT EXISTS welcome_channel_id UUID REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE server_bots ADD COLUMN IF NOT EXISTS welcome_message TEXT;
CREATE TABLE IF NOT EXISTS server_bot_welcomes (
  server_id   UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  welcomed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_server_bot_welcomes_recent ON server_bot_welcomes (server_id, welcomed_at);

-- Reminders a server bot keeps (services/bot-reminders.ts): a member's own
-- ("me lembra amanhã às 20h", kind 'me') and staff's repeating channel
-- announcements (kind 'channel'). Posted by a job with no model call.
-- `next_nonce` is the nonce of the next post, so a claim that ran out after
-- posting finds its message instead of posting twice.
CREATE TABLE IF NOT EXISTS server_bot_reminders (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id       UUID NOT NULL REFERENCES server_bots(id) ON DELETE CASCADE,
  server_id    UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  channel_id   UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('me', 'channel')),
  due_at       TIMESTAMPTZ NOT NULL,
  repeat       TEXT CHECK (repeat IN ('daily', 'weekly')),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled')),
  next_nonce   TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  sent_count   INTEGER NOT NULL DEFAULT 0,
  lease_until  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_server_bot_reminders_due ON server_bot_reminders (due_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_server_bot_reminders_open ON server_bot_reminders (server_id, requester_id) WHERE status = 'pending';

-- The operator's history of bots (services/bot-stats.ts), per São Paulo day.
-- No foreign keys on purpose: a deleted bot or server keeps its past here,
-- while its runs, plans and actions cascade away with it.
CREATE TABLE IF NOT EXISTS server_bot_stats_daily (
  day             DATE NOT NULL,
  server_id       UUID NOT NULL,
  bot_user_id     UUID NOT NULL,
  runs            INTEGER NOT NULL DEFAULT 0,
  replies         INTEGER NOT NULL DEFAULT 0,
  skipped         INTEGER NOT NULL DEFAULT 0,
  failed          INTEGER NOT NULL DEFAULT 0,
  asks            INTEGER NOT NULL DEFAULT 0,
  plans           INTEGER NOT NULL DEFAULT 0,
  plans_confirmed INTEGER NOT NULL DEFAULT 0,
  plans_cancelled INTEGER NOT NULL DEFAULT 0,
  actions_done    INTEGER NOT NULL DEFAULT 0,
  actions_failed  INTEGER NOT NULL DEFAULT 0,
  input_tokens    BIGINT NOT NULL DEFAULT 0,
  output_tokens   BIGINT NOT NULL DEFAULT 0,
  cost_micros     BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, server_id, bot_user_id)
);
ALTER TABLE server_bot_stats_daily ADD COLUMN IF NOT EXISTS cache_read_tokens BIGINT NOT NULL DEFAULT 0;
ALTER TABLE server_bot_stats_daily ADD COLUMN IF NOT EXISTS cache_write_tokens BIGINT NOT NULL DEFAULT 0;

-- Who asked, per day, only to count distinct people. Pruned after 90 days.
CREATE TABLE IF NOT EXISTS server_bot_people_daily (
  day       DATE NOT NULL,
  server_id UUID NOT NULL,
  user_id   UUID NOT NULL,
  runs      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, server_id, user_id)
);

-- Plan steps by tool: what bots are used for.
CREATE TABLE IF NOT EXISTS server_bot_tools_daily (
  day       DATE NOT NULL,
  server_id UUID NOT NULL,
  tool      TEXT NOT NULL,
  done      INTEGER NOT NULL DEFAULT 0,
  failed    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, server_id, tool)
);

-- A bot's face (packages/shared/src/bot-face.ts): one of six colours and one
-- of five base faces. `users.avatar_url` follows them as the PNG the phone
-- apps draw; the web client draws the same face inline, and alive.
ALTER TABLE server_bots ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT 'lime';
ALTER TABLE server_bots ADD COLUMN IF NOT EXISTS face TEXT NOT NULL DEFAULT 'oi';

-- The wizard's practice chat (services/bot-test.ts): turns per person per
-- São Paulo day, reserved before the model is called.
CREATE TABLE IF NOT EXISTS server_bot_test_usage (
  day     DATE NOT NULL,
  user_id UUID NOT NULL,
  turns   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

-- ===================================================================== apps
-- The apps platform (docs/APPS.md): small interactive things a person starts in
-- a channel and others join. Behind the runtime flag `apps` (per server,
-- default off); nothing reads these tables yet. Everything here is NEW tables,
-- placed at the END of the file on purpose: creating a table with a foreign key
-- takes a SHARE ROW EXCLUSIVE lock on the table it references (users, servers,
-- channels, messages) until the file commits, so the later this block sits, the
-- shorter that window is. No ALTER on any existing table (pitfall 22). Nothing
-- here stores a game file, a file name, an app event or message text. Session
-- state is set back to '{}' when a session ends and ended rows are deleted 30
-- days later by the worker.

-- Who ships an app. 'pqp' is first party. Third-party rows arrive only with the
-- submission path; the columns exist so the catalog never needs a migration to
-- tell first party from third party.
CREATE TABLE IF NOT EXISTS app_publishers (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,30}[a-z0-9]$'),
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 64),
  kind TEXT NOT NULL DEFAULT 'third_party' CHECK (kind IN ('first_party', 'third_party')),
  -- The pqp account that owns a third-party publisher. NULL for 'pqp'.
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  suspended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_app_publishers_owner
  ON app_publishers (owner_user_id) WHERE owner_user_id IS NOT NULL;

-- One row per app id, forever. `status` is the operator's lifecycle switch and
-- `global_enabled` the master switch on the dashboard; per server availability
-- is `server_apps`. `current_version` is what NEW sessions pin: a live session
-- keeps the version it started on.
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,30}[a-z0-9]$'),
  publisher_id TEXT NOT NULL REFERENCES app_publishers(id),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'review', 'live', 'retired')),
  current_version TEXT,
  global_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  -- Listed communities stay locked for every app until the operator records an
  -- explicit safety decision for THIS app (docs/CONTENT_SAFETY.md). Even then a
  -- community needs its own server_apps.operator_enabled.
  community_unlocked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The operator's "released on every server" switch for THIS app. With it on, a
-- server with no decision of its own (no server_apps row, or operator_enabled
-- NULL) counts as released, including a server created tomorrow; an explicit
-- operator_enabled FALSE still wins, and a public community still needs
-- community_unlocked. Default FALSE is the behaviour before the column existed.
-- Only an operator write sets it, never the catalog loader (docs/APPS.md).
-- `apps` is a handful of rows, so this one statement takes no hot table.
ALTER TABLE apps ADD COLUMN IF NOT EXISTS default_operator_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- One row per (app, version). The manifest is stored verbatim, validated by
-- `validateAppManifest` before the insert. A version is immutable: the same
-- (app_id, version) with a different manifest_sha256 is refused by the loader.
CREATE TABLE IF NOT EXISTS app_versions (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK (char_length(version) BETWEEN 5 AND 64),
  manifest JSONB NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  entry_sha256 TEXT NOT NULL CHECK (entry_sha256 ~ '^[0-9a-f]{64}$'),
  -- 'repo': built from apps/<id> in this repository and loaded from the
  -- committed catalog at boot. 'submission': uploaded by a publisher (later).
  source TEXT NOT NULL DEFAULT 'repo' CHECK (source IN ('repo', 'submission')),
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  -- One key per line of the review checklist, for example
  -- {"sandbox": true, "noNetwork": true, "romPolicy": true, "license": true}.
  review_checklist JSONB NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT CHECK (review_note IS NULL OR char_length(review_note) <= 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (app_id, version)
);

-- `apps.current_version` must name an existing version of the same app. The two
-- tables reference each other, so the constraint is added once both exist, and
-- it is DEFERRED so one transaction can insert the app and its first version.
-- A NULL current_version (an app with no version yet) is not checked. The
-- guard keeps the file idempotent.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'apps_current_version_fk'
  ) THEN
    ALTER TABLE apps
      ADD CONSTRAINT apps_current_version_fk
      FOREIGN KEY (id, current_version) REFERENCES app_versions(app_id, version)
      DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;

-- Per server availability. NULL means "not decided", which is OFF unless the
-- app's default_operator_enabled is on (then it is released). The owner
-- can only switch off what the operator switched on (owner_enabled FALSE),
-- never the reverse. Availability is: flag `apps` AND apps.status = 'live' AND
-- apps.global_enabled AND COALESCE(operator_enabled, apps.default_operator_enabled)
-- IS TRUE AND owner_enabled IS NOT FALSE AND (the server is not a listed
-- community OR apps.community_unlocked).
CREATE TABLE IF NOT EXISTS server_apps (
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  operator_enabled BOOLEAN,
  owner_enabled BOOLEAN,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (server_id, app_id)
);
CREATE INDEX IF NOT EXISTS idx_server_apps_app_on
  ON server_apps (app_id) WHERE operator_enabled IS TRUE;

-- A live app in a channel. One per channel (the partial unique index, the same
-- shape as channel_sessions). `state` is the app's shared JSON, at most 16 KB,
-- revisioned; it is set back to '{}' when the session ends. `summary` keeps
-- what the quiet "terminou" card needs once the state is gone. The exact 16 KB
-- cap (16384 bytes of compact JSON) is the application's job. The size CHECK is
-- only a backstop and is deliberately looser: it measures the state as Postgres
-- prints jsonb: one space after each colon and comma (`{"a": 1, "b": 2}`, up to
-- 1.5 times the compact form) and every number written out in full (`1e-300`
-- prints as 300 digits, up to about 50 times for the widest doubles). A limit
-- tight to either could refuse a state the application accepted, so it is 1 MiB,
-- above 16384 x 52, and only bounds a row that got past the application. That
-- bound holds for what the application writes: JSON.stringify of a parsed value,
-- whose numbers are doubles (at most 1.8e308, 309 digits printed), never the raw
-- text a client sent (`1e100000` is valid numeric to Postgres, Infinity to JS).
CREATE TABLE IF NOT EXISTS app_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  app_version TEXT NOT NULL,
  started_by UUID REFERENCES users(id) ON DELETE SET NULL,
  host_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'ended')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN (
    'host', 'moderator', 'operator', 'idle', 'host-gone', 'app-disabled',
    'empty', 'max-duration', 'channel-gone', 'flag-off'
  )),
  ended_by UUID REFERENCES users(id) ON DELETE SET NULL,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  state_rev BIGINT NOT NULL DEFAULT 0,
  -- When the host's last socket went away. The 2 minute handoff grace counts
  -- from here; NULL while the host is present.
  host_gone_at TIMESTAMPTZ,
  -- When the last participant left. The 5 minute empty sweep counts from here.
  empty_since TIMESTAMPTZ,
  -- The system message (messages.system_kind = 'app_session') the timeline
  -- card hangs on. Looked up by this column: messages gets no new column.
  timeline_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  -- {"participants": 4, "durationSeconds": 1380} once ended.
  summary JSONB,
  FOREIGN KEY (app_id, app_version) REFERENCES app_versions(app_id, version),
  CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
  CHECK ((status = 'ended') = (end_reason IS NOT NULL)),
  CHECK (octet_length(state::text) <= 1048576)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_sessions_one_live_per_channel
  ON app_sessions (channel_id) WHERE status = 'live';
-- The next three also serve the cascades: deleting a server or a channel finds
-- its sessions (retained ended ones too, for 30 days) through these, and a
-- partial index on live rows would leave that delete scanning the table.
CREATE INDEX IF NOT EXISTS idx_app_sessions_server
  ON app_sessions (server_id, status);
CREATE INDEX IF NOT EXISTS idx_app_sessions_channel
  ON app_sessions (channel_id, started_at DESC);
-- Deleting an account sets these to NULL; the lookup is by the column.
CREATE INDEX IF NOT EXISTS idx_app_sessions_started_by
  ON app_sessions (started_by) WHERE started_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_sessions_host_user
  ON app_sessions (host_user_id) WHERE host_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_sessions_ended_by
  ON app_sessions (ended_by) WHERE ended_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_sessions_live_by_app
  ON app_sessions (app_id) WHERE status = 'live';
CREATE INDEX IF NOT EXISTS idx_app_sessions_ended_at
  ON app_sessions (ended_at) WHERE status = 'ended';
CREATE INDEX IF NOT EXISTS idx_app_sessions_timeline_message
  ON app_sessions (timeline_message_id) WHERE timeline_message_id IS NOT NULL;

-- Who is in a session. `seat_id` is random per session and is the only
-- identifier the app ever sees. `left_at` set means the person left on
-- purpose. `orphaned_at` set means the socket went away: the seat is held for
-- 90 s (the voice resume window) and then released by the sweep, the same split
-- as voice_raised_hands. `instance_id` is the API process that owns the socket,
-- so a per-instance sweep can reclaim its own rows (pitfall 13).
CREATE TABLE IF NOT EXISTS app_session_participants (
  session_id UUID NOT NULL REFERENCES app_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seat_id TEXT NOT NULL CHECK (seat_id ~ '^[A-Za-z0-9_-]{16,32}$'),
  role TEXT NOT NULL CHECK (role IN ('player', 'spectator')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  orphaned_at TIMESTAMPTZ,
  instance_id TEXT,
  PRIMARY KEY (session_id, user_id),
  UNIQUE (session_id, seat_id)
);
-- Host handoff picks the longest-seated active participant: this serves "the
-- active participants of a session by joined_at".
CREATE INDEX IF NOT EXISTS idx_app_participants_active
  ON app_session_participants (session_id, joined_at)
  WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_app_participants_orphaned
  ON app_session_participants (orphaned_at)
  WHERE orphaned_at IS NOT NULL AND left_at IS NULL;
-- Not partial: it is also how deleting an account finds every seat it held,
-- the ones already left included.
CREATE INDEX IF NOT EXISTS idx_app_participants_user
  ON app_session_participants (user_id, left_at);
-- The per-instance sweep reads the rows THIS process owns: its orphans past the
-- hold and the ghosts its socket map no longer holds.
CREATE INDEX IF NOT EXISTS idx_app_participants_instance_active
  ON app_session_participants (instance_id)
  WHERE left_at IS NULL AND instance_id IS NOT NULL;

-- The join sheet is shown once per person per app. `identity_granted` is the
-- optional "deixar este app ver o meu id" box (capabilities.identity
-- 'user-id'), revocable in Configurações, Apps. The derived id is
-- HMAC(derived key 'pqp-app-identity', app_id || user_id): computed, never
-- stored.
CREATE TABLE IF NOT EXISTS app_consents (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  -- The manifest version whose capabilities the person accepted. A new version
  -- that asks for MORE (a capability diff) shows the sheet again.
  accepted_version TEXT NOT NULL,
  identity_granted BOOLEAN NOT NULL DEFAULT FALSE,
  consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, app_id)
);

-- Every operator or owner change to app availability or review, for the
-- dashboard history and the "who switched this off" question.
CREATE TABLE IF NOT EXISTS app_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('dashboard', 'moderator', 'owner', 'boot')),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN (
    'status', 'global', 'operator-server', 'owner-server', 'community-unlock',
    'review', 'current-version', 'disable-everywhere', 'catalog-load'
  )),
  app_id TEXT NOT NULL,
  app_version TEXT,
  server_id UUID REFERENCES servers(id) ON DELETE SET NULL,
  before JSONB,
  after JSONB,
  sessions_ended INT NOT NULL DEFAULT 0,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- 'default-operator' (the app-wide release switch) joined the list later.
-- Rewritten only when the constraint does not already allow it, so a boot that
-- changes nothing does not drop it. `app_admin_audit` is a small table.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'app_admin_audit'::regclass
       AND conname = 'app_admin_audit_action_check'
       AND pg_get_constraintdef(oid) LIKE '%default-operator%'
  ) THEN
    ALTER TABLE app_admin_audit DROP CONSTRAINT IF EXISTS app_admin_audit_action_check;
    ALTER TABLE app_admin_audit
      ADD CONSTRAINT app_admin_audit_action_check
      CHECK (action IN (
        'status', 'global', 'operator-server', 'owner-server', 'community-unlock',
        'review', 'current-version', 'disable-everywhere', 'catalog-load',
        'default-operator'
      ));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_app_admin_audit_app ON app_admin_audit (app_id, at DESC);
-- Deleting a server or an account sets these to NULL; the lookup is by the column.
CREATE INDEX IF NOT EXISTS idx_app_admin_audit_server
  ON app_admin_audit (server_id) WHERE server_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_admin_audit_actor
  ON app_admin_audit (actor_user_id) WHERE actor_user_id IS NOT NULL;

-- The first-party publisher. Top-level DML, listed in BOOT_EVERY_TIME_SWEEPS:
-- idempotent and cheap, and a test database that ran `TRUNCATE users CASCADE`
-- gets it back on the next boot.
INSERT INTO app_publishers (id, display_name, kind)
VALUES ('pqp', 'pqp', 'first_party')
ON CONFLICT (id) DO NOTHING;

-- SAVES NA CONTA (Locadora, runtime flag `locadora_save_sync`, per server,
-- default off; docs/EMULATOR_ROOM.md rule 7, server/src/apps/locadora-saves.ts).
-- What lives here is a person's own battery saves and save states and their
-- small thumbnails, never a game file, its title or its box art. A save is
-- keyed by `game_key = HMAC-SHA256(salt, sha256 of the game file)`, computed in
-- the person's browser: the raw hash never arrives. The bytes are objects in
-- the attachments bucket under `locadora-saves/<user id>/`, PUT and GET by the
-- browser with presigned URLs; these rows only name them.
CREATE TABLE IF NOT EXISTS locadora_save_salts (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  salt BYTEA NOT NULL CHECK (octet_length(salt) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The last time the person asked with the flag ON. With the flag off, reads
  -- and deletes keep working for 30 days from here (the read-only window).
  last_on_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS locadora_saves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_key TEXT NOT NULL CHECK (game_key ~ '^[A-Za-z0-9_-]{43}$'),
  kind TEXT NOT NULL CHECK (kind IN ('sram', 'state')),
  -- 0: the battery save, or the rolling autosave; 1 to 4: the manual slots.
  slot SMALLINT NOT NULL CHECK (slot BETWEEN 0 AND 4),
  rev INT NOT NULL CHECK (rev >= 1),
  size INT NOT NULL CHECK (size >= 0),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  object_key TEXT NOT NULL,
  thumb_key TEXT,
  thumb_size INT NOT NULL DEFAULT 0 CHECK (thumb_size >= 0),
  platform TEXT NOT NULL CHECK (platform ~ '^[A-Za-z0-9._+-]{1,32}$'),
  core TEXT NOT NULL CHECK (core ~ '^[A-Za-z0-9._+-]{1,32}$'),
  core_version TEXT NOT NULL CHECK (core_version ~ '^[A-Za-z0-9._+-]{1,32}$'),
  device_kind TEXT NOT NULL CHECK (device_kind IN ('computer', 'phone', 'tablet')),
  -- A random id the browser keeps for itself, so "from another device" can be
  -- told. Not a fingerprint.
  device_id TEXT NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_-]{16,32}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind <> 'sram' OR slot = 0),
  UNIQUE (user_id, game_key, kind, slot)
);
-- The 365 day retention sweep.
CREATE INDEX IF NOT EXISTS idx_locadora_saves_updated ON locadora_saves (updated_at);

-- The three older versions of a battery save, so "used the other one" can be
-- undone. Counted in the 8 MB.
CREATE TABLE IF NOT EXISTS locadora_save_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  save_id UUID NOT NULL REFERENCES locadora_saves(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rev INT NOT NULL,
  size INT NOT NULL CHECK (size >= 0),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  object_key TEXT NOT NULL,
  device_kind TEXT NOT NULL CHECK (device_kind IN ('computer', 'phone', 'tablet')),
  device_id TEXT NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_-]{16,32}$'),
  saved_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_locadora_save_history_save ON locadora_save_history (save_id, rev DESC);
CREATE INDEX IF NOT EXISTS idx_locadora_save_history_user ON locadora_save_history (user_id);

-- An upload handed a presigned PUT and not committed yet. Counted in the quota
-- while it is young; the sweep drops it (and its object) after an hour.
CREATE TABLE IF NOT EXISTS locadora_save_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_key TEXT NOT NULL CHECK (game_key ~ '^[A-Za-z0-9_-]{43}$'),
  kind TEXT NOT NULL CHECK (kind IN ('sram', 'state')),
  slot SMALLINT NOT NULL CHECK (slot BETWEEN 0 AND 4),
  base_rev INT NOT NULL CHECK (base_rev >= 0),
  size INT NOT NULL CHECK (size >= 1),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  object_key TEXT NOT NULL,
  thumb_key TEXT,
  thumb_size INT NOT NULL DEFAULT 0 CHECK (thumb_size >= 0),
  platform TEXT NOT NULL,
  core TEXT NOT NULL,
  core_version TEXT NOT NULL,
  device_kind TEXT NOT NULL CHECK (device_kind IN ('computer', 'phone', 'tablet')),
  device_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_locadora_save_uploads_user ON locadora_save_uploads (user_id);
CREATE INDEX IF NOT EXISTS idx_locadora_save_uploads_created ON locadora_save_uploads (created_at);

-- ---------------------------------------------------------------- Baú+ payments
-- A fan pays a creator for the VIP cargo (docs/BAU_PAYMENTS.md). The CREATOR
-- is the merchant: every charge is made by a payment provider on the creator's
-- own payout account, and pqp keeps only these records, never the money. All
-- empty unless the `bau_payments` runtime flag is on for a server and a
-- provider is configured; a self-host with payments off never writes a row.

-- The one plan a server sells (one active plan per server for now).
CREATE TABLE IF NOT EXISTS bau_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  price_cents INT NOT NULL CHECK (price_cents BETWEEN 500 AND 20000),
  currency TEXT NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  perks JSONB NOT NULL DEFAULT '[]'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bau_plans_one_active
  ON bau_plans (server_id) WHERE active;

-- Where a server's money goes: the creator's account at the provider. The
-- connect flow is a later slice; `account_ref` is the provider's id for it
-- (never a secret: keys, when a provider needs one, live elsewhere encrypted).
CREATE TABLE IF NOT EXISTS bau_payout_accounts (
  server_id UUID PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  account_ref TEXT NOT NULL,
  seller_name TEXT NOT NULL CHECK (char_length(seller_name) BETWEEN 1 AND 80),
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'disabled')),
  connected_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per fan per server, reused across months and re-subscriptions.
-- `vip_owned` is the SOURCE marker: TRUE only when this membership put the
-- VIP row in `member_roles`, so a revoke never removes a VIP staff gave by
-- hand, and a lapsed paid VIP never survives. `vip_granted_at` against
-- `server_members.joined_at` is how a rejoin (kick, leave: the FK cascade
-- drops the role) is told apart from staff taking the cargo away on purpose.
CREATE TABLE IF NOT EXISTS bau_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES bau_plans(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'grace', 'expired', 'cancelled', 'refunded')),
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  first_paid_at TIMESTAMPTZ,
  last_paid_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  expired_at TIMESTAMPTZ,
  -- The `period_end` the renewal reminder was sent for: one per month.
  reminded_for TIMESTAMPTZ,
  vip_owned BOOLEAN NOT NULL DEFAULT FALSE,
  vip_granted_at TIMESTAMPTZ,
  vip_revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (server_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_bau_memberships_user ON bau_memberships (user_id);
CREATE INDEX IF NOT EXISTS idx_bau_memberships_due
  ON bau_memberships (period_end) WHERE status IN ('active', 'grace', 'cancelled');
CREATE INDEX IF NOT EXISTS idx_bau_memberships_vip_owned
  ON bau_memberships (server_id) WHERE vip_owned;

-- One charge. `provider_ref` is the provider's id, unique per provider, which
-- is what a webhook names. Seller and provider label are copied in at
-- creation so a receipt still says who sold it after an account changes.
CREATE TABLE IF NOT EXISTS bau_payment_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id UUID NOT NULL REFERENCES bau_memberships(id) ON DELETE CASCADE,
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES bau_plans(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  -- The payout account the charge was made on, so a re-fetch still reaches
  -- it after the creator connects a different one.
  account_ref TEXT NOT NULL,
  provider_ref TEXT,
  method TEXT NOT NULL CHECK (method IN ('pix', 'card')),
  kind TEXT NOT NULL CHECK (kind IN ('first', 'renewal')),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'expired', 'failed', 'cancelled', 'refunded')),
  failure_reason TEXT,
  pix_code TEXT,
  redirect_url TEXT,
  seller_name TEXT NOT NULL,
  provider_label TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bau_payment_attempts_ref
  ON bau_payment_attempts (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bau_payment_attempts_membership
  ON bau_payment_attempts (membership_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bau_payment_attempts_pending
  ON bau_payment_attempts (expires_at) WHERE status = 'pending';

-- Every provider notification, once. The primary key is the idempotency: a
-- webhook delivered twice finds its row and does nothing the second time.
CREATE TABLE IF NOT EXISTS bau_payment_events (
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL,
  provider_ref TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  error TEXT,
  PRIMARY KEY (provider, event_id)
);
CREATE INDEX IF NOT EXISTS idx_bau_payment_events_received ON bau_payment_events (received_at);

-- jam channels
--
-- A JAM IS A CHANNEL THAT HOLDS SONGS, AND A SONG IS A PILE OF RECORDED STEMS.
-- The channel is `type = 'jam'` and never carries a message. A song is a row
-- of `jam_songs`; a track (one instrument, one person, one audio object and an
-- optional video) is a row of `jam_tracks`. The wire contract and every rule
-- these tables serve are in packages/shared/src/jam.ts; the operator's page is
-- docs/JAM.md.
--
-- Pitfall 22: nothing here adds a column to an existing table. The only
-- statement that touches one is the type CHECK below, and every table is new.
-- Every jam table is here, so the feature costs one hash-changing deploy.

-- The type CHECK, written like the forum one above it and for the same reasons
-- (see the long comment there): no lock when 'jam' is already allowed, DROP and
-- ADD otherwise, every error out except `check_violation` (a rollback image
-- meeting rows of a newer type), and no validation scan when the constraint it
-- replaces was VALIDATED and allows nothing outside this list. The list is the
-- forum block's plus 'jam'. `db-boot-schema.test.ts` runs it under a held lock.
DO $$
DECLARE
  covered BOOLEAN;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'channels'::regclass
       AND conname = 'channels_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''jam''%'
  ) THEN
    SELECT c.convalidated
           AND pg_get_constraintdef(c.oid)
               ~ '^CHECK \(\(type = ANY \(ARRAY\[''[a-z_]+''::text(, ''[a-z_]+''::text)*\]\)\)\)$'
           AND NOT EXISTS (
             SELECT 1
               FROM regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') AS m(v)
              WHERE m.v[1] NOT IN ('text', 'voice', 'category', 'thread', 'watch_party', 'forum', 'jam')
           )
      INTO covered
      FROM pg_constraint c
     WHERE c.conrelid = 'channels'::regclass
       AND c.conname = 'channels_type_check';
    BEGIN
      ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
      IF covered THEN
        ALTER TABLE channels
          ADD CONSTRAINT channels_type_check
          CHECK (type IN ('text', 'voice', 'category', 'thread', 'watch_party', 'forum', 'jam'))
          NOT VALID;
      ELSE
        ALTER TABLE channels
          ADD CONSTRAINT channels_type_check
          CHECK (type IN ('text', 'voice', 'category', 'thread', 'watch_party', 'forum', 'jam'));
      END IF;
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'channels_type_check left as it was: a row has a channel type this schema does not know (a rollback?)';
    END;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS jam_songs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The jam channel. Deleting it deletes its songs; the server's delete
  -- service reads the object keys first (they are only named here).
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  -- Denormalised copy of channels.server_id (a channel never moves between
  -- servers), so a permission check starts from the song.
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  -- SET NULL: the song and everybody else's tracks outlive the account
  -- ("Conta excluída"). The author's OWN tracks do not: see jam_tracks.
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  -- NULL means an original.
  artist TEXT,
  -- open: anybody who can post; wanted: only `wanted_instruments`; closed: the
  -- author alone. The author may always add. There is no 'private' state: a
  -- song is as private as its channel.
  join_mode TEXT NOT NULL DEFAULT 'open'
    CONSTRAINT jam_songs_join_mode_check CHECK (join_mode IN ('open', 'wanted', 'closed')),
  -- Empty unless join_mode = 'wanted'. Values are the instruments of
  -- packages/shared/src/jam.ts; the service validates them (a CHECK on array
  -- elements would make adding an instrument a schema change).
  wanted_instruments TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The bump the list sorts on: edit, track added, changed or removed.
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  -- Idempotent create: a retried POST with the same nonce returns the song.
  client_nonce TEXT
);

-- The list, both orders. Keyset on (sort key, id); live songs only.
CREATE INDEX IF NOT EXISTS idx_jam_songs_activity
  ON jam_songs (channel_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_songs_created
  ON jam_songs (channel_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
-- ON DELETE CASCADE from servers and SET NULL from users probe these.
-- Every song of a channel, deleted or not (the cascade's key read).
CREATE INDEX IF NOT EXISTS idx_jam_songs_channel_all ON jam_songs (channel_id);
CREATE INDEX IF NOT EXISTS idx_jam_songs_server ON jam_songs (server_id);
CREATE INDEX IF NOT EXISTS idx_jam_songs_author ON jam_songs (author_id) WHERE author_id IS NOT NULL;
-- The nonce is a retry key for LIVE songs only. The first version of this
-- index (`idx_jam_songs_nonce`) also covered soft-deleted rows, so a create that
-- reused the nonce of a deleted song hit it and answered 500. Replaced by the
-- partial one below; the old one is dropped after the new one exists, so there
-- is never a moment without the uniqueness a racing retry relies on. Pitfall
-- 22: `jam_songs` is a small table behind a dark flag, so the build and the
-- DROP are brief, and DROP INDEX IF EXISTS takes no lock once the index is gone.
CREATE UNIQUE INDEX IF NOT EXISTS idx_jam_songs_nonce_live
  ON jam_songs (channel_id, author_id, client_nonce)
  WHERE client_nonce IS NOT NULL AND deleted_at IS NULL;
DROP INDEX IF EXISTS idx_jam_songs_nonce;

CREATE TABLE IF NOT EXISTS jam_tracks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  -- CASCADE, unlike the song: a person's recording is their data and goes with
  -- their account (the account delete reads the keys first).
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- guitar | bass | drums | vocals | keys | other. Validated in the service.
  instrument TEXT NOT NULL,
  label TEXT,
  -- The audio object, which is required, and the optional video. Objects are
  -- named by `jam/<server id>/...` keys the server generated at upload mint.
  audio_key TEXT NOT NULL,
  audio_content_type TEXT NOT NULL,
  audio_bytes BIGINT NOT NULL,
  video_key TEXT,
  video_content_type TEXT,
  video_bytes BIGINT,
  -- The upload that carried the audio: the idempotency of "add track".
  audio_upload_id UUID,
  -- The timeline, in the units of packages/shared/src/jam.ts "THE TIMELINE".
  -- offset_ms may be negative; the trims cut the audio at play time only.
  offset_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  trim_start_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  trim_end_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL,
  gain DOUBLE PRECISION NOT NULL DEFAULT 1,
  -- At most 400 numbers in 0..1: the waveform, drawn without the audio.
  peaks JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Whether the default mix plays this take. The service sets it true for the
  -- first live take of an instrument in a song and false after.
  in_mix BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  -- Set once the sweep has deleted the objects of a deleted track.
  media_purged_at TIMESTAMPTZ,
  CONSTRAINT jam_tracks_gain_check CHECK (gain >= 0 AND gain <= 2),
  CONSTRAINT jam_tracks_duration_check CHECK (duration_ms > 0),
  CONSTRAINT jam_tracks_trim_check
    CHECK (trim_start_ms >= 0 AND trim_end_ms >= 0 AND trim_start_ms + trim_end_ms < duration_ms),
  CONSTRAINT jam_tracks_peaks_check
    CHECK (jsonb_typeof(peaks) = 'array' AND jsonb_array_length(peaks) <= 400)
);

-- The MP4 copy of a camera video, for the players that cannot play WebM (iOS,
-- Safari). Made by the worker (`speech_jobs` kind `jam_video_transcode`,
-- services/jam-video-transcode.ts), never by a request. Three nullable columns:
-- RESERVE, UPLOAD, CONFIRM, like a voice note's playback copy. `video_mp4_key`
-- is written BEFORE the object is PUT, so a delete that reads keys after that
-- point (the sweep, a channel, a server, an account) removes it, or finds it
-- not there yet; `video_mp4_content_type` is written last and is the only
-- thing a read looks at, so a half-made copy is never offered. All three NULL
-- is the state of every track that exists today and of one the worker has not
-- reached: the read then offers the recorded file, exactly as before.
ALTER TABLE jam_tracks ADD COLUMN IF NOT EXISTS video_mp4_key TEXT;
ALTER TABLE jam_tracks ADD COLUMN IF NOT EXISTS video_mp4_content_type TEXT;
ALTER TABLE jam_tracks ADD COLUMN IF NOT EXISTS video_mp4_bytes BIGINT;

-- The OPUS LISTENING COPY of a stem (`speech_jobs` kind `jam_audio_copy`,
-- services/jam-audio-copy.ts). The recorded FLAC stays the source of truth: the
-- studio records against it and every export is made from it. The copy is only
-- ever offered to LISTENERS (the public site and the in-app public view), and
-- only while the runtime flag `jam_audio_copy` is on. Same shape as the MP4
-- copy above: RESERVE (`audio_listen_key`, written before the PUT so every
-- delete that reads keys removes a half-made object too), UPLOAD, CONFIRM
-- (`audio_listen_content_type`, written last, is all a read looks at). All
-- three NULL is every track that exists today and one the worker has not
-- reached: the read then offers the original alone, exactly as before.
ALTER TABLE jam_tracks ADD COLUMN IF NOT EXISTS audio_listen_key TEXT;
ALTER TABLE jam_tracks ADD COLUMN IF NOT EXISTS audio_listen_content_type TEXT;
ALTER TABLE jam_tracks ADD COLUMN IF NOT EXISTS audio_listen_bytes BIGINT;

-- The worker's job for it is a `speech_jobs` row keyed by the TRACK, the same
-- shape the Baú's captions job took for a post: the column and the kind are
-- added here, after `jam_tracks` exists, because speech_jobs is created long
-- before it. The constraint rewrites are guarded so a boot that finds them in
-- place takes no lock on the table.
ALTER TABLE speech_jobs ADD COLUMN IF NOT EXISTS track_id UUID
  REFERENCES jam_tracks(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'speech_jobs'::regclass
       AND conname = 'speech_jobs_kind_check'
       AND pg_get_constraintdef(oid) LIKE '%jam_audio_copy%'
  ) THEN
    ALTER TABLE speech_jobs DROP CONSTRAINT IF EXISTS speech_jobs_kind_check;
    ALTER TABLE speech_jobs ADD CONSTRAINT speech_jobs_kind_check CHECK (
      kind IN ('voice_note', 'voice_transcode', 'party_question', 'community_home_captions',
               'jam_video_transcode', 'jam_audio_copy')
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'speech_jobs'::regclass
       AND conname = 'speech_jobs_check'
       AND pg_get_constraintdef(oid) LIKE '%track_id%'
  ) THEN
    ALTER TABLE speech_jobs DROP CONSTRAINT IF EXISTS speech_jobs_check;
    ALTER TABLE speech_jobs ADD CONSTRAINT speech_jobs_check CHECK (
      kind = 'party_question' OR attachment_id IS NOT NULL OR post_id IS NOT NULL
        OR track_id IS NOT NULL
    );
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- One transcode job per track EVER, the enqueue's dedupe (and what the
-- backfill sweep checks against). The row cascades with the track.
CREATE UNIQUE INDEX IF NOT EXISTS idx_speech_jobs_kind_track
  ON speech_jobs (kind, track_id) WHERE track_id IS NOT NULL;

-- The backfill's scan (`enqueueMissingJamVideoTranscodes`): live videos with no
-- copy, newest first. Small by construction, so the scan that finds nothing to
-- queue touches few rows however many tracks the table holds.
CREATE INDEX IF NOT EXISTS idx_jam_tracks_video_pending
  ON jam_tracks (created_at DESC)
  WHERE video_key IS NOT NULL AND video_mp4_content_type IS NULL AND deleted_at IS NULL;

-- The audio copy's backfill walk (`enqueueMissingJamAudioCopies`): live lossless
-- tracks with no copy, newest first, in the order of a keyset cursor
-- ((created_at, id) < cursor), so a pass reads only its own few rows. Small by construction (a track leaves it
-- the moment its copy is confirmed or its job settles without one), so the scan
-- that finds nothing to queue touches few rows however many tracks exist.
CREATE INDEX IF NOT EXISTS idx_jam_tracks_audio_copy_pending
  ON jam_tracks (created_at DESC, id DESC)
  WHERE audio_content_type = 'audio/flac' AND audio_listen_content_type IS NULL
    AND deleted_at IS NULL;

-- Every track of a song, deleted or not: the cascade's key read and the
-- ON DELETE CASCADE from jam_songs (the partial index below cannot answer
-- either, it holds live tracks only).
CREATE INDEX IF NOT EXISTS idx_jam_tracks_song_all ON jam_tracks (song_id);
-- A song's live tracks, oldest first: the detail read, and every count.
CREATE INDEX IF NOT EXISTS idx_jam_tracks_song
  ON jam_tracks (song_id, created_at, id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_tracks_author ON jam_tracks (author_id);
-- One track per upload: a retried claim finds it instead of adding a second.
CREATE UNIQUE INDEX IF NOT EXISTS idx_jam_tracks_audio_upload
  ON jam_tracks (audio_upload_id) WHERE audio_upload_id IS NOT NULL;
-- The sweep's read: deleted tracks whose objects are still in the bucket.
CREATE INDEX IF NOT EXISTS idx_jam_tracks_purge
  ON jam_tracks (deleted_at) WHERE deleted_at IS NOT NULL AND media_purged_at IS NULL;

CREATE TABLE IF NOT EXISTS jam_track_votes (
  track_id UUID NOT NULL REFERENCES jam_tracks(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (track_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_jam_track_votes_user ON jam_track_votes (user_id);

-- The ledger of signed uploads, the Baú's `community_home_media_uploads` shape:
-- an upload is minted (this row, with a server-generated key), PUT by the
-- browser, then claimed by a track in the same transaction that inserts it.
-- A row nobody claims is swept, object and all, an hour later.
CREATE TABLE IF NOT EXISTS jam_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  uploader_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 'audio' | 'video'
  kind TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set in the transaction that inserts the track.
  claimed_at TIMESTAMPTZ,
  -- Set by the sweep BEFORE it deletes the object: a claim refuses a swept
  -- upload, so a track can never be committed against an object the sweep is
  -- about to remove.
  swept_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_jam_uploads_unclaimed
  ON jam_uploads (created_at) WHERE claimed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_uploads_song ON jam_uploads (song_id);
CREATE INDEX IF NOT EXISTS idx_jam_uploads_channel ON jam_uploads (channel_id);
CREATE INDEX IF NOT EXISTS idx_jam_uploads_server ON jam_uploads (server_id);
CREATE INDEX IF NOT EXISTS idx_jam_uploads_uploader ON jam_uploads (uploader_id);

-- A song's cover picture: at most one per song, and the object is named by the
-- ledger row (`jam_uploads`, kind 'cover') it was claimed from. Its own table,
-- like every other jam table, so the feature adds no column to `jam_songs` and
-- no lock to a boot (pitfall 22). Both foreign keys CASCADE: a deleted song
-- takes its cover row, and a deleted uploader takes the ledger row (their
-- objects are deleted by key, `jam-keys.ts`) and with it the cover they set.
-- Replaced or removed covers leave an unreferenced 'cover' ledger row that the
-- sweep collects (`sweepJamMedia`).
CREATE TABLE IF NOT EXISTS jam_song_covers (
  song_id UUID PRIMARY KEY REFERENCES jam_songs(id) ON DELETE CASCADE,
  upload_id UUID NOT NULL REFERENCES jam_uploads(id) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jam_song_covers_upload ON jam_song_covers (upload_id);
-- The sweep's read: claimed cover uploads, to find the ones no song points at.
CREATE INDEX IF NOT EXISTS idx_jam_uploads_cover_claimed
  ON jam_uploads (claimed_at) WHERE kind = 'cover' AND claimed_at IS NOT NULL;

-- public jams
--
-- A PUBLIC JAM IS A SONG ANYBODY CAN HEAR WITHOUT AN ACCOUNT. The wire
-- contract and every rule these tables serve are in
-- packages/shared/src/jam-public.ts; the operator's page is docs/JAM_PUBLIC.md.
-- The public version is a VIEW of a `jam_songs` row, never a copy: these
-- tables hold only what being public adds (consent, review, scans, likes,
-- plays, reports, blocks). Behind the runtime flag `jam_public` (global,
-- default off); with it off nothing reads them.
--
-- Pitfall 22. Every table here is new and placed at the end of the file. The
-- one change to existing tables is the block below, which lets a song (and its
-- upload ledger rows) belong to no channel: a standalone public jam. It touches
-- only `jam_songs` and `jam_uploads`, both small and behind dark flags, and it
-- is guarded by the catalog, so it takes no lock once applied.

-- A standalone public jam has no channel and no server. DROP NOT NULL is a
-- catalog change (no rewrite, no scan); the CHECK keeps the two columns
-- together and is added NOT VALID (every existing row has both, and new rows
-- are checked), so it scans nothing either.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid = 'jam_songs'::regclass AND attname = 'channel_id' AND attnotnull) THEN
    ALTER TABLE jam_songs ALTER COLUMN channel_id DROP NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid = 'jam_songs'::regclass AND attname = 'server_id' AND attnotnull) THEN
    ALTER TABLE jam_songs ALTER COLUMN server_id DROP NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid = 'jam_uploads'::regclass AND attname = 'channel_id' AND attnotnull) THEN
    ALTER TABLE jam_uploads ALTER COLUMN channel_id DROP NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid = 'jam_uploads'::regclass AND attname = 'server_id' AND attnotnull) THEN
    ALTER TABLE jam_uploads ALTER COLUMN server_id DROP NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'jam_songs'::regclass AND conname = 'jam_songs_place_check') THEN
    ALTER TABLE jam_songs
      ADD CONSTRAINT jam_songs_place_check CHECK ((channel_id IS NULL) = (server_id IS NULL)) NOT VALID;
  END IF;
END $$;

-- The retry key of a standalone song's create (the channel one,
-- `idx_jam_songs_nonce_live`, treats a NULL channel as distinct every time).
CREATE UNIQUE INDEX IF NOT EXISTS idx_jam_songs_standalone_nonce
  ON jam_songs (author_id, client_nonce)
  WHERE channel_id IS NULL AND client_nonce IS NOT NULL AND deleted_at IS NULL;
-- The sweep's read: standalone songs whose starter's account is gone.
CREATE INDEX IF NOT EXISTS idx_jam_songs_standalone_orphan
  ON jam_songs (created_at) WHERE channel_id IS NULL AND author_id IS NULL AND deleted_at IS NULL;

-- One row per song that was ever published. A status is derived from the
-- columns (`publicationStatus` in services/jam-public.ts): removed_at (an
-- operator), unpublished_at (its starter or a server moderator), review_state
-- 'pending' (a new account's first), hidden_at (reports), else live.
CREATE TABLE IF NOT EXISTS jam_public_songs (
  song_id UUID PRIMARY KEY REFERENCES jam_songs(id) ON DELETE CASCADE,
  -- The last (re)publish: the `new` order.
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The first publish: what the daily publish limit counts.
  first_published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_by UUID REFERENCES users(id) ON DELETE SET NULL,
  show_origin BOOLEAN NOT NULL DEFAULT TRUE,
  review_state TEXT NOT NULL DEFAULT 'none'
    CONSTRAINT jam_public_songs_review_check
    CHECK (review_state IN ('none', 'pending', 'approved', 'rejected')),
  -- The last operator decision on it. Reports filed before it do not count
  -- toward the auto-hide again.
  reviewed_at TIMESTAMPTZ,
  hidden_at TIMESTAMPTZ,
  unpublished_at TIMESTAMPTZ,
  unpublish_reason TEXT,
  removed_at TIMESTAMPTZ,
  removed_reason TEXT,
  plays_count BIGINT NOT NULL DEFAULT 0,
  likes_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_jam_public_songs_new
  ON jam_public_songs (published_at DESC, song_id DESC)
  WHERE unpublished_at IS NULL AND removed_at IS NULL AND hidden_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_public_songs_top
  ON jam_public_songs (likes_count DESC, published_at DESC, song_id DESC)
  WHERE unpublished_at IS NULL AND removed_at IS NULL AND hidden_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_public_songs_publisher
  ON jam_public_songs (published_by, first_published_at);
CREATE INDEX IF NOT EXISTS idx_jam_public_songs_queue
  ON jam_public_songs (published_at)
  WHERE review_state = 'pending' OR hidden_at IS NOT NULL;
-- The starter's "auto-accept outside takes" switch. NULL is off (the default);
-- a timestamp is on, and is WHEN it went on: only takes recorded at or after it
-- are admitted without the starter's tap (`admitAutoAcceptedTakes`), so the
-- requests already waiting keep waiting for a person. Nullable, no rewrite.
ALTER TABLE jam_public_songs ADD COLUMN IF NOT EXISTS auto_accept_since TIMESTAMPTZ;

-- One answer per person per song. No row is "not answered", which is no.
CREATE TABLE IF NOT EXISTS jam_public_consents (
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  choice TEXT NOT NULL
    CONSTRAINT jam_public_consents_choice_check CHECK (choice IN ('yes', 'audio_only', 'no')),
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (song_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_jam_public_consents_user ON jam_public_consents (user_id);

-- What being public adds to one track: review, an operator's removal, the
-- video scan. A track with NO row here is not public (fail closed: a write
-- that failed after the track was inserted leaves it private, never public).
-- Rows are written when a song is published (for every live track) and when a
-- track is added to a published song.
CREATE TABLE IF NOT EXISTS jam_public_tracks (
  track_id UUID PRIMARY KEY REFERENCES jam_tracks(id) ON DELETE CASCADE,
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 'recorded': added to a song that was already public (counts toward the
  -- daily take limit); 'published': there when the song was made public.
  origin TEXT NOT NULL CONSTRAINT jam_public_tracks_origin_check
    CHECK (origin IN ('recorded', 'published')),
  -- Arrived through public access from somebody other than the starter: a
  -- request in the starter's inbox while it is out of the mix.
  outside BOOLEAN NOT NULL DEFAULT FALSE,
  review_state TEXT NOT NULL DEFAULT 'none'
    CONSTRAINT jam_public_tracks_review_check
    CHECK (review_state IN ('none', 'pending', 'approved', 'rejected')),
  reviewed_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  removed_reason TEXT,
  -- The frame scan of the video (packages/shared/src/jam-public.ts, SCANNING).
  -- `video_scan_key` is the object the verdict is about: a verdict whose key is
  -- not the track's current `video_key` is void and the video is not public.
  video_scan_status TEXT NOT NULL DEFAULT 'none'
    CONSTRAINT jam_public_tracks_video_check
    CHECK (video_scan_status IN ('none', 'pending', 'passed', 'flagged', 'rejected', 'unscanned', 'skipped')),
  video_scan_key TEXT,
  video_scan_provider TEXT,
  video_scan_score DOUBLE PRECISION,
  video_scan_labels JSONB NOT NULL DEFAULT '[]'::jsonb,
  video_scan_frames INTEGER,
  video_scanned_at TIMESTAMPTZ,
  video_claimed_at TIMESTAMPTZ,
  video_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_song ON jam_public_tracks (song_id);
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_author ON jam_public_tracks (author_id);
-- The audio copy's backfill walks the tracks of public songs first, newest published
-- first, in the order of a keyset cursor (`enqueueMissingJamAudioCopies`).
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_backfill
  ON jam_public_tracks (created_at DESC, track_id DESC)
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_recorded
  ON jam_public_tracks (author_id, created_at) WHERE origin = 'recorded';
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_video_pending
  ON jam_public_tracks (created_at) WHERE video_scan_status = 'pending';
-- When auto-accept put this outside take in the mix. Set ONCE, in the same
-- statement that sets `jam_tracks.in_mix`: after that the take is an ordinary
-- part, so the starter taking it out of the mix again is not undone by the next
-- sweep. NULL: not admitted that way.
ALTER TABLE jam_public_tracks ADD COLUMN IF NOT EXISTS auto_admitted_at TIMESTAMPTZ;
-- When the song's starter declined this outside take (set by the delete that answers it, never by the
-- take's own author deleting it). "Tuas músicas" lists a refusal for thirty days from it, which is how a
-- sender who was not online at that moment can still learn it. NULL: not declined.
ALTER TABLE jam_public_tracks ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ;
-- What the minute sweep reads: outside takes still out of the mix and never admitted.
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_auto_due
  ON jam_public_tracks (song_id) WHERE outside AND auto_admitted_at IS NULL AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_public_tracks_review
  ON jam_public_tracks (created_at) WHERE review_state = 'pending';

-- The image scanner's verdict on one cover object, keyed by the ledger row
-- that names it: a replaced cover is a new upload and a new verdict.
CREATE TABLE IF NOT EXISTS jam_public_cover_scans (
  upload_id UUID PRIMARY KEY REFERENCES jam_uploads(id) ON DELETE CASCADE,
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  status TEXT NOT NULL
    CONSTRAINT jam_public_cover_scans_status_check
    CHECK (status IN ('pending', 'passed', 'flagged', 'rejected', 'unscanned')),
  provider TEXT,
  score DOUBLE PRECISION,
  labels JSONB NOT NULL DEFAULT '[]'::jsonb,
  scanned_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jam_public_cover_scans_song ON jam_public_cover_scans (song_id);
CREATE INDEX IF NOT EXISTS idx_jam_public_cover_scans_pending
  ON jam_public_cover_scans (created_at) WHERE status = 'pending';

-- Objects a scan rejected, kept as evidence (docs/CONTENT_SAFETY.md,
-- "Retention"). No foreign key on purpose: the row outlives the song, the
-- track and the server, and every jam key reader (`jam-keys.ts`, the sweeps)
-- skips a key named here, so a cascade never deletes the evidence.
CREATE TABLE IF NOT EXISTS jam_public_quarantine (
  storage_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CONSTRAINT jam_public_quarantine_kind_check CHECK (kind IN ('cover', 'video')),
  song_id UUID,
  track_id UUID,
  uploader_id UUID REFERENCES users(id) ON DELETE SET NULL,
  scan_provider TEXT,
  scan_score DOUBLE PRECISION,
  scan_labels JSONB NOT NULL DEFAULT '[]'::jsonb,
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jam_public_quarantine_at ON jam_public_quarantine (quarantined_at);

-- One like per account per song. `jam_public_songs.likes_count` is kept in
-- step in the same transaction.
CREATE TABLE IF NOT EXISTS jam_public_likes (
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (song_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_jam_public_likes_user ON jam_public_likes (user_id);

-- A play counted: one row per song per viewer per clock hour. `viewer` is an
-- HMAC of the account id or the address, never either in the clear. The
-- primary key IS the dedupe, on every machine at once; rows older than a few
-- hours are swept.
CREATE TABLE IF NOT EXISTS jam_public_play_marks (
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  viewer TEXT NOT NULL,
  hour_bucket INTEGER NOT NULL,
  PRIMARY KEY (song_id, viewer, hour_bucket)
);
CREATE INDEX IF NOT EXISTS idx_jam_public_play_marks_hour ON jam_public_play_marks (hour_bucket);

-- Reports of a public song or one part of it, by a signed-in person. The
-- moderation record is the row in `reports` (the instance queue) this points
-- at; this table is what the auto-hide counts (distinct reporters per song)
-- and the daily report limit reads.
CREATE TABLE IF NOT EXISTS jam_public_reports (
  id BIGSERIAL PRIMARY KEY,
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  track_id UUID,
  reporter_id UUID REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  details TEXT,
  report_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jam_public_reports_song ON jam_public_reports (song_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jam_public_reports_reporter ON jam_public_reports (reporter_id, created_at);

-- The durable half of the Jam take notices (`jam_take_notices` flag,
-- docs/JAM_PUBLIC.md "Telling the starter"): "somebody sent a part" for the
-- starter ('take') and "the starter answered" for the sender ('accepted',
-- 'refused'). ONE open row per (person, song, kind): a second take on the song
-- raises `count` and adds its instrument, so a burst is one item, and the row
-- upsert is the claim that two API machines share (`pushed_at` decides who
-- pushes). The 'take' row's count and instruments are read live from the takes
-- still waiting; the stored ones are only what it said when it was last
-- touched. `title` is a snapshot for the push copy.
CREATE TABLE IF NOT EXISTS jam_take_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CONSTRAINT jam_take_notices_kind_check CHECK (kind IN ('take', 'accepted', 'refused')),
  song_id UUID NOT NULL REFERENCES jam_songs(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  instruments TEXT[] NOT NULL DEFAULT '{}',
  count INTEGER NOT NULL DEFAULT 1 CHECK (count > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  pushed_at TIMESTAMPTZ,
  acked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jam_take_notices_open
  ON jam_take_notices (user_id, song_id, kind) WHERE acked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_jam_take_notices_old ON jam_take_notices (updated_at);

-- Accounts an operator blocked from publishing and recording publicly.
CREATE TABLE IF NOT EXISTS jam_public_blocks (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT,
  blocked_by UUID REFERENCES users(id) ON DELETE SET NULL,
  blocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Every operator and moderator action on the public version. No foreign keys:
-- an audit row outlives what it is about. `actor_id` NULL with actor_kind
-- 'dashboard' is the machine token.
CREATE TABLE IF NOT EXISTS jam_public_audit (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  song_id UUID,
  track_id UUID,
  user_id UUID,
  actor_id UUID,
  actor_kind TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jam_public_audit_song ON jam_public_audit (song_id, created_at);

-- THE FIRST-NIGHT TEST (services/first-night.ts, docs/FIRST_NIGHT_TEST.md,
-- runtime flag `first_night_test`). One row per account that reached the point
-- where the two halves differ: which half it is in, when, and the one room
-- made for it (test half only). Both halves get a row at the same moment, so
-- the comparison is between people who got equally far. `room_created_at`
-- outlives the room: a deleted room is never made again. No other person is
-- named here; company and return are read from `user_daily_stats` and
-- `user_activity_days`, which hold counts. Gone with the account.
CREATE TABLE IF NOT EXISTS first_night_test (
  user_id         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  arm             TEXT NOT NULL CHECK (arm IN ('test', 'control')),
  enrolled_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  room_id         UUID REFERENCES servers(id) ON DELETE SET NULL,
  room_created_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_first_night_test_room
  ON first_night_test (room_id) WHERE room_id IS NOT NULL;
