/**
 * Vitest setupFile: `TRUNCATE users ... CASCADE` without rebuilding the tables
 * that were already empty.
 *
 * Nearly every DB-backed test starts with one. `users` is referenced, through
 * others, by almost the whole schema, and Postgres gives each of those tables
 * and each of their indexes a new file whether or not it held a row: about
 * 300 ms a time, which came to over a third of the suite in CI. A test fills a
 * handful of tables.
 *
 * So the statement is sent as this block instead. What it leaves behind is the
 * same: every table TRUNCATE would have reached is empty, and with RESTART
 * IDENTITY every sequence they own starts again. It takes the same ACCESS
 * EXCLUSIVE locks first, so it still waits for a transaction in flight and
 * cannot miss its rows. It is one statement, like the original.
 *
 * It is the real TRUNCATE when a table has grown past 4 MB (which also throws
 * the dead rows away) and when the role is not a superuser (switching the
 * foreign keys and row triggers off for the DELETE needs one).
 */
import pg from "pg";

const TRUNCATE =
  /^\s*TRUNCATE\s+(?:TABLE\s+)?([a-z_][a-z0-9_]*(?:\s*,\s*[a-z_][a-z0-9_]*)*)(\s+RESTART\s+IDENTITY)?\s+CASCADE\s*;?\s*$/i;

/** The block for a plain `TRUNCATE a, b [RESTART IDENTITY] CASCADE`, or null for anything else. */
export function fastTruncate(sql: string): string | null {
  const match = TRUNCATE.exec(sql);
  if (!match) {
    return null;
  }
  const tables = match[1]!.split(",").map((name) => name.trim());
  const restart = Boolean(match[2]);
  return `DO $fast_truncate$
DECLARE
  reached regclass[];
  filled regclass[] := '{}';
  t regclass;
  s regclass;
  found boolean;
BEGIN
  WITH RECURSIVE reach(oid) AS (
    SELECT unnest(ARRAY[${tables.map((name) => `'${name}'`).join(", ")}]::regclass[])::oid
    UNION
    SELECT fk.conrelid FROM pg_constraint fk JOIN reach ON fk.confrelid = reach.oid
     WHERE fk.contype = 'f'
  )
  SELECT array_agg(oid::regclass ORDER BY oid) INTO reached FROM reach;

  EXECUTE 'LOCK TABLE ' || array_to_string(reached, ', ') || ' IN ACCESS EXCLUSIVE MODE';

  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
     OR EXISTS (SELECT 1 FROM unnest(reached) r WHERE pg_relation_size(r) > 4 * 1024 * 1024)
  THEN
    EXECUTE 'TRUNCATE ' || array_to_string(reached, ', ') || '${restart ? " RESTART IDENTITY" : ""} CASCADE';
    RETURN;
  END IF;

  FOREACH t IN ARRAY reached LOOP
    IF pg_relation_size(t) > 0 THEN
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM ' || t || ')' INTO found;
      IF found THEN
        filled := filled || t;
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('session_replication_role', 'replica', true);
  FOREACH t IN ARRAY filled LOOP
    EXECUTE 'DELETE FROM ' || t;
  END LOOP;
  PERFORM set_config('session_replication_role', 'origin', true);
${
  restart
    ? `
  FOR s IN
    SELECT d.objid::regclass FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
     WHERE d.refobjid = ANY (reached::oid[]) AND d.classid = 'pg_class'::regclass
       AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') AND c.relkind = 'S'
  LOOP
    EXECUTE 'SELECT is_called FROM ' || s INTO found;
    IF found THEN
      EXECUTE 'ALTER SEQUENCE ' || s || ' RESTART';
    END IF;
  END LOOP;`
    : ""
}
END
$fast_truncate$`;
}

// Every pool and every client in the suite goes through this one method.
const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: unknown }).query = function (
  this: pg.Client,
  ...args: unknown[]
) {
  if (typeof args[0] === "string") {
    args[0] = fastTruncate(args[0]) ?? args[0];
  }
  return query.apply(this, args);
};
