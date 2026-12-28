import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The worker's jobs the way `worker.ts` starts them, on a real Postgres and a
 * small pool. The sweeps' own tests call each sweep directly, so what a job
 * inherits from the process that started it was never seen there. The check
 * itself is `test/setup/no-nested-checkout.ts`, which fails this file when a
 * job asks for a second connection.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
// Read when the pool is first built, which is after this.
process.env.PG_POOL_MAX = "3";
// Storage "on", so no sweep returns early. With no rows nothing is called.
process.env.S3_ENDPOINT = "http://127.0.0.1:9";
process.env.S3_BUCKET = "jobs-pool-test";
process.env.S3_ACCESS_KEY_ID = "test";
process.env.S3_SECRET_ACCESS_KEY = "test";

const { getPool, initDb, closePool } = await import("./db.js");
const { startAppCatalogLoad } = await import("./apps/catalog.js");
const { startColdJobs } = await import("./jobs.js");
const { isAttachmentsConfigured } = await import("./services/attachments.js");

/** Until no connection has been in use for a while. */
async function poolQuiet(): Promise<void> {
  const pool = getPool();
  for (let quiet = 0; quiet < 10; ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    quiet = pool.waitingCount === 0 && pool.totalCount === pool.idleCount ? quiet + 1 : 0;
  }
}

describeDb("the worker's jobs and the pool", () => {
  beforeAll(async () => {
    await initDb();
    await getPool().query("TRUNCATE users, servers CASCADE");
    // The cascade empties `app_publishers`; a boot puts the first one back.
    await initDb();
  });
  afterAll(closePool);

  it("runs the boot sweeps and one tick of every job without a nested checkout", async () => {
    expect(isAttachmentsConfigured()).toBe(true);
    const failures = vi.spyOn(console, "error");
    // Every interval fires once, now, still in the context it was created in.
    let ticks = 0;
    const interval = vi.spyOn(globalThis, "setInterval").mockImplementation(((
      run: () => void,
    ) => {
      ticks += 1;
      return setTimeout(run, 0);
    }) as unknown as typeof setInterval);
    let jobs;
    try {
      // The two lines of `worker.ts`: the load is not awaited, so its
      // transaction is open while the boot sweeps run.
      void startAppCatalogLoad();
      jobs = startColdJobs();
    } finally {
      interval.mockRestore();
    }
    await poolQuiet();
    jobs.stop();
    expect(ticks).toBeGreaterThan(35);
    // A failed tick is only logged, and would hide the queries after it.
    expect(failures.mock.calls).toEqual([]);
  });
});
