import { describe, expect, it } from "vitest";
import { jamSiteLinkFrom } from "./jam-site-link";

describe("jamSiteLinkFrom", () => {
  it("is off unless the build sets a URL", () => {
    expect(jamSiteLinkFrom(undefined)).toBeNull();
    expect(jamSiteLinkFrom("  ")).toBeNull();
    expect(jamSiteLinkFrom("https://jam.pqp.gg")).toBe("https://jam.pqp.gg");
  });
});
