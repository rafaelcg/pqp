import { afterEach, describe, expect, it, vi } from "vitest";

async function read(page: unknown) {
  vi.resetModules();
  vi.stubGlobal("window", { __PQP_PAGE_BUILD__: page });
  const { RUNNING_BUILD } = await import("./build-info");
  return RUNNING_BUILD;
}

describe("which build this page runs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is what the page says", async () => {
    const build = { build: "20183f6c", builtAt: 1798607766566 };
    expect(await read(build)).toEqual(build);
  });

  it("is dev, which is never compared, when the page says nothing", async () => {
    expect(await read(undefined)).toEqual({ build: "dev", builtAt: 0 });
  });
});
