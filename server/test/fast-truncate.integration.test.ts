import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fastTruncate } from "./setup/fast-truncate";

describe("which statements the test setup rewrites", () => {
  it("takes a plain TRUNCATE ... CASCADE and nothing else", () => {
    expect(fastTruncate("TRUNCATE users RESTART IDENTITY CASCADE")).toContain("'users'");
    expect(fastTruncate("\n  truncate a,\n b cascade;")).toContain("'a', 'b'");
    for (const sql of [
      "TRUNCATE users",
      "TRUNCATE users RESTART IDENTITY",
      "TRUNCATE users CASCADE; SELECT 1",
      'TRUNCATE "Users" CASCADE',
      "SELECT 'TRUNCATE users CASCADE'",
    ]) {
      expect(fastTruncate(sql)).toBeNull();
    }
  });
});

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

describe.skipIf(!url)("the rewritten TRUNCATE leaves what the real one leaves", () => {
  const db = new pg.Client({ connectionString: url });
  const other = new pg.Client({ connectionString: url });
  const S = "fast_truncate_test";

  beforeAll(async () => {
    for (const client of [db, other]) {
      await client.connect();
      await client.query(`SET search_path = ${S}`);
    }
    await db.query(`
      DROP SCHEMA IF EXISTS ${S} CASCADE;
      CREATE SCHEMA ${S};
      CREATE TABLE root (id BIGSERIAL PRIMARY KEY, name text);
      CREATE TABLE child (id BIGSERIAL PRIMARY KEY, root_id bigint REFERENCES root ON DELETE RESTRICT);
      CREATE TABLE grandchild (child_id bigint REFERENCES child ON DELETE RESTRICT);
      CREATE TABLE empty_child (root_id bigint REFERENCES root);
      CREATE TABLE apart (id BIGSERIAL PRIMARY KEY);
      CREATE TABLE fired (what text);
      CREATE FUNCTION note() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN INSERT INTO ${S}.fired VALUES (TG_TABLE_NAME); RETURN OLD; END $$;
      CREATE TRIGGER t AFTER DELETE ON root FOR EACH ROW EXECUTE FUNCTION note();
    `);
  });

  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`);
    await Promise.all([db.end(), other.end()]);
  });

  async function fill() {
    await db.query(`
      TRUNCATE root, child, grandchild, empty_child, apart, fired RESTART IDENTITY;
      INSERT INTO root (name) VALUES ('a'), ('b');
      INSERT INTO child (root_id) VALUES (1), (2), (2);
      INSERT INTO grandchild VALUES (3);
      INSERT INTO apart DEFAULT VALUES;
    `);
  }

  /** Rows per table, and the id the next insert would get. */
  async function state() {
    const { rows } = await db.query(`
      SELECT (SELECT count(*)::int FROM root) root, (SELECT count(*)::int FROM child) child,
             (SELECT count(*)::int FROM grandchild) grandchild,
             (SELECT count(*)::int FROM empty_child) empty_child,
             (SELECT count(*)::int FROM apart) apart, (SELECT count(*)::int FROM fired) fired,
             (SELECT last_value + is_called::int FROM root_id_seq)::int next_root,
             (SELECT last_value + is_called::int FROM child_id_seq)::int next_child,
             (SELECT last_value + is_called::int FROM apart_id_seq)::int next_apart`);
    return rows[0];
  }

  for (const sql of ["TRUNCATE root RESTART IDENTITY CASCADE", "TRUNCATE root CASCADE"]) {
    it(sql, async () => {
      // A trailing comment keeps the first one out of the rewrite.
      await fill();
      await db.query(`${sql} -- as Postgres does it`);
      const real = await state();
      await fill();
      await db.query(sql);
      expect(await state()).toEqual(real);
      expect(real).toMatchObject({ root: 0, child: 0, grandchild: 0, apart: 1, fired: 0 });
      // Foreign keys are back on for the test that follows.
      await expect(db.query("INSERT INTO child (root_id) VALUES (99)")).rejects.toThrow(
        /foreign key/,
      );
    });
  }

  it("waits for a transaction in flight and takes its rows too", async () => {
    await fill();
    await other.query("BEGIN");
    await other.query("INSERT INTO root (name) VALUES ('late')");
    const cleaned = db.query("TRUNCATE root RESTART IDENTITY CASCADE");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await other.query("COMMIT");
    await cleaned;
    expect(await state()).toMatchObject({ root: 0, child: 0, next_root: 1 });
  });

  it("is the real TRUNCATE for a table that has grown", async () => {
    await fill();
    await db.query("INSERT INTO root (name) SELECT repeat('x', 1000) FROM generate_series(1, 6000)");
    await db.query("TRUNCATE root RESTART IDENTITY CASCADE");
    const { rows } = await db.query("SELECT pg_relation_size('root')::int size");
    expect(rows[0].size).toBe(0);
    expect(await state()).toMatchObject({ root: 0, child: 0, next_root: 1 });
  });
});
