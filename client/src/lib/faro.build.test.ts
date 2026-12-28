// @vitest-environment node
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Error reporting once shipped switched off with every test green: `faro.ts`
 * read the collector URL and the BUILT code got `{}` (see `buildEnv` there).
 * The tests in `faro.test.ts` inject their env, so only a real build of the
 * module can see that.
 */
describe("faro.ts after a production build", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("carries the collector URL the build was given", async () => {
    vi.stubEnv("VITE_FARO_URL", "https://faro.invalid/collect/build-test");

    const result = await build({
      configFile: false,
      envDir: false,
      logLevel: "silent",
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL("./faro.ts", import.meta.url)),
          formats: ["es"],
        },
        rollupOptions: { external: ["@grafana/faro-web-sdk"] },
      },
    });

    const code = [result]
      .flat()
      .flatMap((bundle) => ("output" in bundle ? bundle.output : []))
      .map((file) => (file.type === "chunk" ? file.code : ""))
      .join("\n");
    expect(code).toContain("https://faro.invalid/collect/build-test");
  });
});
