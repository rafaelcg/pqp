import { describe, expect, it } from "vitest";
import { clerkPreconnect } from "./clerk-preconnect";

const key = (host: string) => `pk_live_${btoa(`${host}$`)}`;

describe("the early connections to Clerk", () => {
  it("name the key's host, one without cookies and one with", () => {
    expect(clerkPreconnect(key("clerk.example.com"))).toEqual([
      {
        tag: "link",
        attrs: { rel: "preconnect", href: "https://clerk.example.com", crossorigin: true },
        injectTo: "head-prepend",
      },
      {
        tag: "link",
        attrs: { rel: "preconnect", href: "https://clerk.example.com" },
        injectTo: "head-prepend",
      },
    ]);
  });

  it("are absent without a key that names a host", () => {
    for (const none of [undefined, "", "pk_live_", "pk_live_!!", "nonsense", key('x"><script>')]) {
      expect(clerkPreconnect(none)).toEqual([]);
    }
  });
});
