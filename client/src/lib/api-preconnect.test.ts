import { describe, expect, it } from "vitest";
import { apiPreconnect } from "./api-preconnect";

describe("the early connection to the API", () => {
  it("names the API's origin, on the connection that carries no cookies", () => {
    expect(apiPreconnect("https://api.example/base")).toEqual([
      {
        tag: "link",
        attrs: { rel: "preconnect", href: "https://api.example", crossorigin: true },
        injectTo: "head-prepend",
      },
    ]);
  });

  it("is absent when the API is the page's own origin", () => {
    for (const none of [undefined, "", " ", "/"]) {
      expect(apiPreconnect(none)).toEqual([]);
    }
  });
});
