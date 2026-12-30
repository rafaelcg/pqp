import { afterEach, describe, expect, it, vi } from "vitest";
import { isStaleBuild } from "./client-version";

async function read(page: unknown) {
  vi.resetModules();
  vi.stubGlobal("window", { __PQP_PAGE_BUILD__: page });
  const { RUNNING_BUILD } = await import("./build-info");
  return RUNNING_BUILD;
}

describe("which build this page runs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is what the page says", async () => {
    const build = { build: "20183f6c", builtAt: 1798607766566 };
    expect(await read(build)).toEqual(build);
  });

  it("is dev, which is never compared, when the page says nothing", async () => {
    expect(await read(undefined)).toEqual({ build: "dev", builtAt: 0 });
  });

  it("is never dev in production: it says so out loud and still compares", async () => {
    vi.stubEnv("PROD", true);
    const loud = vi.spyOn(console, "error").mockImplementation(() => {});
    const running = await read(undefined);
    expect(running).toEqual({ build: "unknown", builtAt: 0 });
    expect(loud).toHaveBeenCalledTimes(1);
    expect(isStaleBuild(running, { build: "20183f6c", builtAt: 1 })).toBe(true);
  });
});
